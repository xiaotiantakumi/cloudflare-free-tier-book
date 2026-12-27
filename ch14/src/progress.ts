import { env } from "cloudflare:workers";
import { json } from "./http.ts";
import { questions } from "./questions.ts";
import { requireMember } from "./users.ts";

const PAGE = 20;
const MEMORY = 60 * 1000;

type Sum = { answered: number; correct: number };
type Play = { day: string; id: string; correct: number | null };

/** 進み具合を開いた会員、全員の合計。1日1回だけ集計し、1行に置いてある。 */
let memory: { value: Sum | null; until: number } | undefined;

async function everyone(): Promise<Sum | null> {
	if (memory && memory.until > Date.now()) return memory.value;
	const saved = await env.DB.prepare(
		"SELECT value FROM settings WHERE name = 'everyone'",
	).first<string>("value");
	const value = saved === null ? null : (JSON.parse(saved) as Sum);
	memory = { value, until: Date.now() + MEMORY };
	return value;
}

/** 定期実行から呼ぶ。値が変わったときだけ書く。書いたら true。 */
export async function updateEveryone(): Promise<boolean> {
	const { meta } = await env.DB.prepare(
		`INSERT INTO settings (name, value)
		 SELECT 'everyone', json_object('answered', ifnull(sum(answered), 0), 'correct', ifnull(sum(correct), 0))
		 FROM progress WHERE TRUE
		 ON CONFLICT (name) DO UPDATE SET value = excluded.value WHERE value IS NOT excluded.value`,
	).run();
	return meta.changes > 0;
}

/** 履歴の続きの目印。前のページの最後の行の「日付,問題の ID」。 */
function readCursor(request: Request): [day: string, id: string] | null | undefined {
	const before = new URL(request.url).searchParams.get("before");
	if (before === null) return null;
	const [, day, id] = before.match(/^(\d{4}-\d{2}-\d{2}),(\w{1,20})$/) ?? [];
	return day && id ? [day, id] : undefined;
}

/** 解いた記録を新しい順に1ページ。続きは、ページ番号ではなく、前の最後の行から探す。 */
export function historyOf(userId: string, before: [day: string, id: string] | null) {
	return env.DB.prepare(
		`SELECT day, question_id AS id, correct FROM plays
		 WHERE user_id = ? AND (day, question_id) < (?, ?)
		 ORDER BY day DESC, question_id DESC LIMIT ?`,
	).bind(userId, ...(before ?? ["9999-99-99", ""]), PAGE);
}

/** 単元ごとの合計。はじめて開いた人だけ、これまでの記録を1回数えて行を作る。 */
export async function topicsOf(userId: string): Promise<(Sum & { topic: string })[]> {
	const read = env.DB.prepare("SELECT topic, answered, correct FROM progress WHERE user_id = ?");
	const { results } = await read.bind(userId).all<Sum & { topic: string }>();
	if (results.length > 0) return results;
	const topics = JSON.stringify(Object.fromEntries(questions.map(({ id, topic }) => [id, topic])));
	const [, made] = await env.DB.batch<Sum & { topic: string }>([
		env.DB.prepare(
			`INSERT INTO progress (user_id, topic, answered, correct)
			 SELECT ?1, ifnull(?2 ->> question_id, 'その他') AS topic, count(*), sum(correct)
			 FROM plays WHERE user_id = ?1 AND correct IS NOT NULL
			   AND NOT EXISTS (SELECT 1 FROM progress WHERE user_id = ?1)
			 GROUP BY topic`,
		).bind(userId, topics),
		read.bind(userId),
	]);
	return made?.results ?? [];
}

/** 有料会員の進み具合。合計は最初のページにだけ付ける。 */
export async function progress(request: Request): Promise<Response> {
	const before = readCursor(request);
	if (before === undefined) return json({ error: "bad_cursor" }, 400);
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	if (!member.paid) return json({ error: "paid_only" }, 403, member.cookies);

	const { results: history } = await historyOf(member.userId, before).all<Play>();
	const last = history.length === PAGE ? history.at(-1) : undefined;
	const page = { history, next: last ? `${last.day},${last.id}` : null };
	if (before) return json(page, 200, member.cookies);

	return json(
		{ ...page, topics: await topicsOf(member.userId), everyone: await everyone() },
		200,
		member.cookies,
	);
}

/** 試験で、覚えた値を忘れさせる。 */
export function forgetEveryone(): void {
	memory = undefined;
}
