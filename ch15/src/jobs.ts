import { env } from "cloudflare:workers";

/** 期限の切れた下書きを、決めた件数までだけ消す。読んだ行と消した数を返す。 */
export async function cleanup(now = Math.floor(Date.now() / 1000), limit = 500) {
	const { meta } = await env.DB.prepare(
		"DELETE FROM drafts WHERE id IN (SELECT id FROM drafts WHERE expires_at < ? LIMIT ?)",
	)
		.bind(now, limit)
		.run();
	return { deleted: meta.changes, rowsRead: meta.rows_read };
}

/** メールを送る前に1通分を取る。今日の上限に届いていたら false。上限は1以上。 */
export async function takeMailSlot(limit: number, time = Date.now()): Promise<boolean> {
	const day = new Date(time).toISOString().slice(0, 10);
	const row = await env.DB.prepare(
		`INSERT INTO mail_count (day, sent) VALUES (?1, 1)
		 ON CONFLICT DO UPDATE SET sent = sent + 1 WHERE sent < ?2
		 RETURNING sent`,
	)
		.bind(day, limit)
		.first();
	return row !== null;
}
