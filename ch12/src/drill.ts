import { env } from "cloudflare:workers";
import { findGuide } from "./guides.ts";
import { json, readBody } from "./http.ts";
import { findQuestion, type Question } from "./questions.ts";
import { type Member, requireMember } from "./users.ts";

/** 無料会員が1日に開ける問題の数。 */
const DAILY_LIMIT = 10;
/** 1回の要求で開ける、または答えられる問題の数。 */
const MAX_BATCH = 20;
const HOUR = 60 * 60 * 1000;
/** 1問ごとの記録を残す日数。合計は progress に残るので、消しても減らない。 */
const KEEP_DAYS = 400;
/** 1回の要求で消す行の上限。残す日数を縮めた日に、消すだけで書く行の枠を使い切らないため。 */
const FORGET_ROWS = 20;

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
	const { results } = await openedToday(userId).all<{ id: string }>();
	const opened = results.map(({ id }) => id);
	return json({ userId, paid, left: leftOf(member, opened.length), opened }, 200, cookies);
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
export async function claim(userId: string, ids: string[]): Promise<Set<string>> {
	const [, after] = await env.DB.batch<{ id: string }>([
		env.DB.prepare(
			`INSERT INTO plays (user_id, day, question_id)
			 SELECT ?1, ?2, value FROM json_each(?3)
			 WHERE value NOT IN (SELECT question_id FROM plays WHERE user_id = ?1 AND day = ?2)
			 ORDER BY key
			 LIMIT max(0, ?4 - (SELECT count(*) FROM plays WHERE user_id = ?1 AND day = ?2))`,
		).bind(userId, dayInJapan(), JSON.stringify(ids), DAILY_LIMIT),
		openedToday(userId),
		forgetOld(userId),
	]);
	return new Set((after?.results ?? []).map(({ id }) => id));
}

/** 上限のない有料会員の分。今日の行を数えないので、何問開いた日でも読む行が増えない。 */
export async function openFreely(userId: string, ids: string[]): Promise<Set<string>> {
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO plays (user_id, day, question_id)
			 SELECT ?1, ?2, value FROM json_each(?3) WHERE TRUE ON CONFLICT DO NOTHING`,
		).bind(userId, dayInJapan(), JSON.stringify(ids)),
		forgetOld(userId),
	]);
	return new Set(ids);
}

/** 自分の古い記録を、古い順に少しずつ消す。どこまで消すかを先に決め、主キーの範囲だけを読む。 */
const forgetOld = (userId: string) =>
	env.DB.prepare(
		`DELETE FROM plays WHERE user_id = ?1 AND (day, question_id) <= (
		   SELECT day, question_id FROM (
		     SELECT day, question_id FROM plays WHERE user_id = ?1 AND day < ?2
		     ORDER BY day, question_id LIMIT ?3)
		   ORDER BY day DESC, question_id DESC LIMIT 1)`,
	).bind(userId, dayInJapan(Date.now() - KEEP_DAYS * 24 * HOUR), FORGET_ROWS);

export async function openQuestions(request: Request): Promise<Response> {
	const body = await readFields(request);
	const wanted = findAll(body?.ids);
	if (!wanted) return json({ error: "not_found" }, 404);
	const member = await requireMember(request);
	if (member instanceof Response) return member;

	const ids = wanted.map(({ id }) => id);
	const opened = await (member.paid ? openFreely : claim)(member.userId, ids);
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

/**
 * 解答を記録する。進み具合の画面を開いたことがある人なら、単元ごとの合計にも足す。
 * 全部できるか、何も変わらないかのどちらかになる。
 */
export async function record(userId: string, marks: Record<string, number>) {
	const today = dayInJapan();
	// 日付が変わる前に開いた問題にも答えられるよう、昨日の分まで見る。
	const yesterday = dayInJapan(Date.now() - 24 * HOUR);
	// 主キーの3列（利用者、日付、問題）を全部決めて探す。その日に何問開いていても、読む行は同じ。
	const sent = `user_id = ?1 AND day IN (?2, ?3)
		AND question_id IN (SELECT key FROM json_each(?4))`;
	// 記録するのは最初の解答だけ。昨日と今日の両方で開いていれば、今日の行に付ける。
	const unanswered = `${sent} AND correct IS NULL AND NOT (day = ?2 AND EXISTS (
		SELECT 1 FROM plays AS newer WHERE newer.user_id = ?1 AND newer.day = ?3
		  AND newer.question_id = plays.question_id))`;
	const given = JSON.stringify(marks);
	const topics = JSON.stringify(
		Object.fromEntries(Object.keys(marks).map((id) => [id, findQuestion(id)?.topic ?? "その他"])),
	);
	const [, , after] = await env.DB.batch<{ id: string; correct: number }>([
		// まだ記録していない分だけを合計に足す。記録するより先に数えるのが大事。
		env.DB.prepare(
			`INSERT INTO progress (user_id, topic, answered, correct)
			 SELECT ?1, ?5 ->> question_id AS topic, count(*), sum(?4 ->> question_id)
			 FROM plays WHERE EXISTS (SELECT 1 FROM progress WHERE user_id = ?1) AND ${unanswered}
			 GROUP BY topic
			 ON CONFLICT (user_id, topic) DO UPDATE
			 SET answered = answered + excluded.answered, correct = correct + excluded.correct`,
		).bind(userId, yesterday, today, given, topics),
		env.DB.prepare(`UPDATE plays SET correct = ?4 ->> question_id WHERE ${unanswered}`).bind(
			userId,
			yesterday,
			today,
			given,
		),
		env.DB.prepare(
			`SELECT question_id AS id, max(day) AS day, correct
			 FROM plays WHERE ${sent} GROUP BY question_id`,
		).bind(userId, yesterday, today, given),
	]);
	return after?.results ?? [];
}

/** まとめて採点する。同じ解答が2回届いても、記録は変わらず、同じ結果を返す。 */
export async function answerQuestions(request: Request): Promise<Response> {
	const body = await readFields(request);
	const marks = gradeAll(body?.answers);
	if (!marks) return json({ error: "bad_choice" }, 400);
	const member = await requireMember(request);
	if (member instanceof Response) return member;

	const recorded = await record(member.userId, marks);
	const results = recorded.map(({ id, correct }) => {
		const { answer, explanation } = findQuestion(id) ?? {};
		// 詳しい解説は有料会員だけに付ける。同梱してあるので、D1 も AI も使わない。
		const guide = member.paid ? findGuide(id) : undefined;
		return { id, correct: correct === 1, answer, explanation, guide };
	});
	if (results.length === 0) return json({ error: "open_first" }, 409, member.cookies);
	return json({ results }, 200, member.cookies);
}
