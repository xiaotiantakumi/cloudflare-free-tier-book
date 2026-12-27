import { env } from "cloudflare:workers";
import { json, readBody } from "./http.ts";
import { findQuestion, type Question, questions } from "./questions.ts";
import { type Member, requireMember } from "./users.ts";

/** 無料会員が1日に開ける問題の数。 */
const DAILY_LIMIT = 10;
/** 1回の要求で開ける、または答えられる問題の数。 */
const MAX_BATCH = 20;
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

const openedToday = (userId: string) =>
	env.DB.prepare("SELECT question_id AS id FROM plays WHERE user_id = ? AND day = ?").bind(
		userId,
		dayInJapan(),
	);

/** トップの画面に要るものを、1回でまとめて返す。 */
export async function me(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	const { userId, paid, cookies } = member;
	const statements = [openedToday(userId)];
	if (paid) statements.push(progressOf(userId));
	const [today, progress] = await env.DB.batch<{ id: string }>(statements);
	const opened = (today?.results ?? []).map(({ id }) => id);
	return json(
		{ userId, paid, left: leftOf(member, opened.length), opened, progress: progress?.results },
		200,
		cookies,
	);
}

type Fields = { ids?: unknown; answers?: unknown } | null;

/** 本文を JSON として読む。大きすぎるもの、JSON でないものは null。中身はまだ信じない。 */
async function readFields(request: Request): Promise<Fields> {
	try {
		return JSON.parse((await readBody(request, 4096)) ?? "null") as Fields;
	} catch {
		return null;
	}
}

/** 送られた ID を確かめて、問題に直す。1つでもおかしければ undefined。 */
function findAll(ids: unknown): Question[] | undefined {
	if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BATCH) return undefined;
	const found = [...new Set(ids)].map((id) => findQuestion(String(id)));
	return found.every((question) => question !== undefined) ? found : undefined;
}

/** 1日の枠を使って、まとめて開く。枠が足りなければ、送られた順に入る分だけ開く。 */
async function claim(userId: string, ids: string[], limit: number): Promise<Set<string>> {
	const [, after] = await env.DB.batch<{ id: string }>([
		env.DB.prepare(
			`INSERT INTO plays (user_id, day, question_id)
			 SELECT ?1, ?2, value FROM json_each(?3)
			 WHERE value NOT IN (SELECT question_id FROM plays WHERE user_id = ?1 AND day = ?2)
			 ORDER BY key
			 LIMIT max(0, ?4 - (SELECT count(*) FROM plays WHERE user_id = ?1 AND day = ?2))`,
		).bind(userId, dayInJapan(), JSON.stringify(ids), limit),
		openedToday(userId),
	]);
	return new Set((after?.results ?? []).map(({ id }) => id));
}

export async function openQuestions(request: Request): Promise<Response> {
	const body = await readFields(request);
	const wanted = findAll(body?.ids);
	if (!wanted) return json({ error: "not_found" }, 404);
	const member = await requireMember(request);
	if (member instanceof Response) return member;

	const ids = wanted.map(({ id }) => id);
	const opened = await claim(member.userId, ids, limitOf(member));
	const list = wanted
		.filter(({ id }) => opened.has(id))
		// 答えと解説は、解答が届くまで渡さない。
		.map(({ id, topic, text, choices }) => ({ id, topic, text, choices }));
	if (list.length === 0) return json({ error: "daily_limit" }, 403, member.cookies);
	return json({ questions: list, left: leftOf(member, opened.size) }, 200, member.cookies);
}

/** 解答を確かめて、「問題の ID と、正解なら1」の組に直す。1つでもおかしければ undefined。 */
function gradeAll(answers: unknown): Record<string, number> | undefined {
	if (typeof answers !== "object" || answers === null) return undefined;
	const entries = Object.entries(answers);
	const wanted = findAll(entries.map(([id]) => id));
	const valid = wanted?.every((question, i) => {
		const choice: unknown = entries[i]?.[1];
		return typeof choice === "number" && choice in question.choices;
	});
	if (!wanted || !valid) return undefined;
	return Object.fromEntries(
		wanted.map(({ id, answer }, i) => [id, entries[i]?.[1] === answer ? 1 : 0]),
	);
}

/** まとめて採点する。同じ解答が2回届いても、記録は変わらず、同じ結果を返す。 */
export async function answerQuestions(request: Request): Promise<Response> {
	const body = await readFields(request);
	const marks = gradeAll(body?.answers);
	if (!marks) return json({ error: "bad_choice" }, 400);
	const member = await requireMember(request);
	if (member instanceof Response) return member;

	// 日付が変わる前に開いた問題にも答えられるよう、昨日の分まで見る。
	const since = dayInJapan(Date.now() - 24 * HOUR);
	const [, after] = await env.DB.batch<{ id: string; correct: number }>([
		// 記録するのは最初の解答だけ。答えを見てから正解に変えられないようにする。
		// 昨日と今日の両方で開いていれば、今日の行に付ける。
		env.DB.prepare(
			`UPDATE plays SET correct = ?3 ->> question_id
			 WHERE user_id = ?1 AND day >= ?2 AND correct IS NULL AND ?3 ->> question_id IS NOT NULL
			   AND NOT EXISTS (SELECT 1 FROM plays AS newer WHERE newer.user_id = ?1
			     AND newer.day > plays.day AND newer.question_id = plays.question_id)`,
		).bind(member.userId, since, JSON.stringify(marks)),
		env.DB.prepare(
			`SELECT question_id AS id, max(day) AS day, correct
			 FROM plays WHERE user_id = ?1 AND day >= ?2 GROUP BY question_id`,
		).bind(member.userId, since),
	]);
	const results = (after?.results ?? [])
		.filter(({ id }) => id in marks)
		.map(({ id, correct }) => {
			const { answer, explanation } = findQuestion(id) ?? {};
			return { id, correct: correct === 1, answer, explanation };
		});
	if (results.length === 0) return json({ error: "open_first" }, 409, member.cookies);
	return json({ results }, 200, member.cookies);
}

/** 進み具合。問題ごとに、答えた回数と正解した回数を返す。 */
const progressOf = (userId: string) =>
	env.DB.prepare(
		`SELECT question_id AS id, count(correct) AS answered, total(correct) AS correct
		 FROM plays WHERE user_id = ? GROUP BY question_id`,
	).bind(userId);
