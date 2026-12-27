import { env } from "cloudflare:workers";
import { askModel } from "./ai.ts";
import { dayInJapan } from "./drill.ts";
import { findGuide } from "./guides.ts";
import { json, readBody } from "./http.ts";
import { requireHuman } from "./human.ts";
import { nextReset } from "./limits.ts";
import { findQuestion, type Question } from "./questions.ts";
import { requireMember } from "./users.ts";

/** 1人が1日に聞ける回数。全体の回数は、設定の AI_DAILY で決める。 */
const PER_MEMBER = 10;
/** 質問の文の長さ。入力の長さでも Neurons が減る。 */
const MAX_TEXT = 200;

/** AI の1日の枠が尽きたと分かったら、戻る時刻まで聞きに行かない。だれにとっても同じ値。 */
let closedUntil = 0;

/** 枠が戻るのは UTC の0時なので、日付も UTC で数える。 */
const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/**
 * 1人の回数と全体の回数を、1つの文で確かめて足す。
 * 両方に空きがあるときだけ2行とも増え、どちらかが足りなければ1行も増えない。
 */
export async function reserve(
	userId: string,
	day = today(),
): Promise<{ ok: boolean; used: number }> {
	const [added, after] = await env.DB.batch<{ used: number }>([
		env.DB.prepare(
			`INSERT INTO ai_usage (day, who, used)
			 SELECT ?1, value, 1 FROM json_each(json_array(?2, 'all'))
			 WHERE ifnull((SELECT used FROM ai_usage WHERE day = ?1 AND who = ?2), 0) < ?3
			   AND ifnull((SELECT used FROM ai_usage WHERE day = ?1 AND who = 'all'), 0) < ?4
			 ON CONFLICT (day, who) DO UPDATE SET used = used + 1`,
		).bind(day, userId, PER_MEMBER, Number(env.AI_DAILY)),
		env.DB.prepare("SELECT used FROM ai_usage WHERE day = ? AND who = ?").bind(day, userId),
	]);
	return { ok: (added?.meta.changes ?? 0) > 0, used: after?.results[0]?.used ?? 0 };
}

/** AI が動かなかったと分かっているときだけ、使った回数を戻す。 */
async function giveBack(userId: string, day: string): Promise<void> {
	await env.DB.prepare(
		"UPDATE ai_usage SET used = used - 1 WHERE day = ? AND who IN (?, 'all') AND used > 0",
	)
		.bind(day, userId)
		.run();
}

/** 昨日までの回数は、もう要らない。定期実行から呼ぶ。 */
export async function forgetUsage(): Promise<number> {
	const { meta } = await env.DB.prepare("DELETE FROM ai_usage WHERE day < ?").bind(today()).run();
	return meta.changes;
}

/**
 * 本人が、昨日か今日に採点まで済ませた問題か。
 * AI には正解も渡すので、まだ解いていない問題を聞かれると、答えが漏れる。
 */
async function hasAnswered(userId: string, questionId: string): Promise<boolean> {
	const yesterday = dayInJapan(Date.now() - 24 * 60 * 60 * 1000);
	const row = await env.DB.prepare(
		`SELECT 1 FROM plays
		 WHERE user_id = ? AND day IN (?, ?) AND question_id = ? AND correct IS NOT NULL LIMIT 1`,
	)
		.bind(userId, yesterday, dayInJapan(), questionId)
		.first();
	return row !== null;
}

type Asked = { question: Question; text: string; human: unknown };

/** 形、大きさ、問題の ID を確かめる。1つでもおかしければ undefined。 */
async function readAsked(request: Request): Promise<Asked | undefined> {
	let body: { id?: unknown; text?: unknown; human?: unknown } | null;
	try {
		body = JSON.parse((await readBody(request, 8192)) ?? "null") as typeof body;
	} catch {
		return undefined;
	}
	const question = typeof body?.id === "string" ? findQuestion(body.id) : undefined;
	const text = typeof body?.text === "string" ? body.text.trim() : "";
	if (!question || !text || text.length > MAX_TEXT) return undefined;
	return { question, text, human: body?.human };
}

export async function ask(request: Request): Promise<Response> {
	const asked = await readAsked(request);
	if (!asked) return json({ error: "bad_question" }, 400);
	const rejected = await requireHuman(asked.human, "ask");
	if (rejected) return rejected;
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	const { userId, paid, cookies } = member;
	if (!paid) return json({ error: "paid_only" }, 403, cookies);
	if (!(await hasAnswered(userId, asked.question.id))) {
		return json({ error: "open_first" }, 409, cookies);
	}

	// 日付と、枠が戻る時刻は、ここで1回だけ決める。聞いている間に朝9時を過ぎても、数えた日の分を戻せる。
	const now = Date.now();
	const day = today(now);
	const reset = nextReset(now);
	const until = reset.toISOString();
	// 聞けない日でも、人が確かめた解説は渡せる。
	const closed = () =>
		json({ error: "ai_closed", until, guide: findGuide(asked.question.id) }, 503, cookies);
	if (now < closedUntil) return closed();
	const { ok, used } = await reserve(userId, day);
	if (!ok && used >= PER_MEMBER) return json({ error: "ask_limit", until }, 403, cookies);
	if (!ok) return closed();

	const reply = await askModel(asked.question, asked.text);
	switch (reply.kind) {
		case "answer":
			return json(
				{ text: reply.text, cut: reply.cut, left: Math.max(0, PER_MEMBER - used) },
				200,
				cookies,
			);
		case "closed":
			closedUntil = Math.max(closedUntil, reset.getTime());
			await giveBack(userId, day);
			return closed();
		case "busy":
			await giveBack(userId, day);
			return json({ error: "ai_busy" }, 503, cookies);
		case "failed":
			// 時間切れなどは、AI が動いた後かもしれない。回数は戻さない。
			return json({ error: "try_again" }, 503, cookies);
	}
}

/** 試験で、枠切れの記憶を消す。 */
export function forgetClosed(): void {
	closedUntil = 0;
}
