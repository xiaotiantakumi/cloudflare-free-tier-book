import { env } from "cloudflare:workers";

export type Signup = { result: "ok" | "already" | "full"; rows: number };

/** 上限に届いていなければ登録する。確かめることと書くことを、1つの batch で行う。 */
export async function signup(userId: string, max: number): Promise<Signup> {
	const exists = await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(userId).first();
	if (exists) return { result: "already", rows: 0 };
	const [added, counted] = await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO users (id) SELECT ?1
			 WHERE (SELECT value FROM counters WHERE name = 'users') < CAST(?2 AS INTEGER)
			 ON CONFLICT DO NOTHING`,
		).bind(userId, max),
		env.DB.prepare(
			"UPDATE counters SET value = value + changes() WHERE name = 'users' AND changes() > 0",
		),
	]);
	const rows = (added?.meta.rows_written ?? 0) + (counted?.meta.rows_written ?? 0);
	if (added?.meta.changes) return { result: "ok", rows };
	// 1行も増えなかった理由は、満員か、同じ人の登録が同時に届いたか。もう一度見て分ける。
	const already = await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(userId).first();
	return { result: already ? "already" : "full", rows };
}
