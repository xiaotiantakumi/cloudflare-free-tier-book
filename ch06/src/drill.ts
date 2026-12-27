import { env } from "cloudflare:workers";
import { json, readBody } from "./http.ts";
import { findQuestion, questions } from "./questions.ts";
import { type Member, requireMember } from "./users.ts";

/** 無料会員が1日に開ける問題の数。 */
const DAILY_LIMIT = 10;
const HOUR = 60 * 60 * 1000;

/** 有料会員には回数の上限がない。問題の数より多くは開けないので、その数を渡しておく。 */
const limitOf = (member: Member) => (member.paid ? questions.length : DAILY_LIMIT);
/** 画面に出す残りの数。上限のない有料会員には null を返す。 */
const leftOf = (member: Member, used: number) =>
	member.paid ? null : Math.max(0, DAILY_LIMIT - used);

/** 日本時間の日付を "2026-12-26" の形で返す。1日の区切りは日本の午前0時。 */
export function dayInJapan(time = Date.now()): string {
	return new Date(time + 9 * HOUR).toISOString().slice(0, 10);
}

/** 問題の一覧。問題文と答えは入れない。 */
export async function listQuestions(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	const used = await env.DB.prepare("SELECT count(*) AS n FROM plays WHERE user_id = ? AND day = ?")
		.bind(member.userId, dayInJapan())
		.first<number>("n");
	const list = questions.map(({ id, topic }) => ({ id, topic }));
	return json({ questions: list, left: leftOf(member, used ?? 0) }, 200, member.cookies);
}

/** 1日の枠を1つ使って問題を開く。同じ日に同じ問題を開き直しても、枠は減らない。 */
async function claim(userId: string, questionId: string, limit: number) {
	const day = dayInJapan();
	const [, after] = await env.DB.batch<{ used: number; opened: number }>([
		env.DB.prepare(
			`INSERT INTO plays (user_id, day, question_id)
			 SELECT ?1, ?2, ?3
			 WHERE (SELECT count(*) FROM plays WHERE user_id = ?1 AND day = ?2) < ?4
			 ON CONFLICT DO NOTHING`,
		).bind(userId, day, questionId, limit),
		env.DB.prepare(
			`SELECT count(*) AS used, count(*) FILTER (WHERE question_id = ?3) AS opened
			 FROM plays WHERE user_id = ?1 AND day = ?2`,
		).bind(userId, day, questionId),
	]);
	const { used = 0, opened = 0 } = after?.results[0] ?? {};
	return { ok: opened > 0, used };
}

export async function openQuestion(request: Request, id: string): Promise<Response> {
	// 問題の一覧は手元にある。ない ID は、ログインも D1 も見ずに断れる。
	const question = findQuestion(id);
	if (!question) return json({ error: "not_found" }, 404);
	const member = await requireMember(request);
	if (member instanceof Response) return member;

	const { ok, used } = await claim(member.userId, id, limitOf(member));
	if (!ok) return json({ error: "daily_limit" }, 403, member.cookies);
	// 答えと解説は、解答が届くまで渡さない。
	const { topic, text, choices } = question;
	const left = leftOf(member, used);
	return json({ id, topic, text, choices, left }, 200, member.cookies);
}

async function readChoice(request: Request, question: { choices: string[] }) {
	const body = await readBody(request, 1000);
	let choice: unknown;
	try {
		({ choice } = JSON.parse(body ?? "") as { choice?: unknown });
	} catch {
		return undefined;
	}
	return typeof choice === "number" && choice in question.choices ? choice : undefined;
}

export async function answerQuestion(request: Request, id: string): Promise<Response> {
	const question = findQuestion(id);
	if (!question) return json({ error: "not_found" }, 404);
	const choice = await readChoice(request, question);
	if (choice === undefined) return json({ error: "bad_choice" }, 400);
	const member = await requireMember(request);
	if (member instanceof Response) return member;

	// 日付が変わる前に開いた問題にも答えられるよう、昨日の分まで見る。
	const since = dayInJapan(Date.now() - 24 * HOUR);
	const latest = `user_id = ?1 AND question_id = ?2 AND day =
		(SELECT max(day) FROM plays WHERE user_id = ?1 AND question_id = ?2 AND day >= ?3)`;
	const [, after] = await env.DB.batch<{ correct: number }>([
		// 記録するのは最初の解答だけ。答えを見てから正解に変えられないようにする。
		env.DB.prepare(`UPDATE plays SET correct = ?4 WHERE ${latest} AND correct IS NULL`).bind(
			member.userId,
			id,
			since,
			choice === question.answer ? 1 : 0,
		),
		env.DB.prepare(`SELECT correct FROM plays WHERE ${latest}`).bind(member.userId, id, since),
	]);
	const play = after?.results[0];
	if (!play) return json({ error: "open_first" }, 409, member.cookies);
	const { answer, explanation } = question;
	return json({ correct: play.correct === 1, answer, explanation }, 200, member.cookies);
}

/** 進み具合。問題ごとに、答えた回数と正解した回数を返す。 */
export async function progress(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	if (!member.paid) return json({ error: "paid_only" }, 403, member.cookies);
	const { results } = await env.DB.prepare(
		`SELECT question_id AS id, count(correct) AS answered, total(correct) AS correct
		 FROM plays WHERE user_id = ? GROUP BY question_id`,
	)
		.bind(member.userId)
		.all();
	return json({ progress: results }, 200, member.cookies);
}
