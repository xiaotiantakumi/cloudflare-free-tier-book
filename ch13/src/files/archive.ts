// 古い記録を、月ごとのファイルにして R2 に移す。ファイルを確かめてから D1 の行を消す。
import type { Sql } from "../quota.ts";
import type { FileGate } from "./guard.ts";

/** 1日に消す行の数。消すのも、D1 の「書いた行」に数えられる。 */
const ROWS_PER_DAY = 1000;
type OldEvent = { id: string; type: string; processed_at: number };

export const archiveKey = (month: string) => `archive/stripe_events/${month}.ndjson`;

/** before（秒）より前に終わった月のうち、いちばん古い1か月を進める。 */
export async function archiveEvents(files: FileGate, sql: Sql, before: number) {
	const limit = new Date(before * 1000).toISOString().slice(0, 7);
	const [oldest] = await sql(
		"SELECT strftime('%Y-%m', min(processed_at), 'unixepoch') AS month FROM stripe_events",
		[],
	);
	const month = oldest?.month;
	if (typeof month !== "string" || month >= limit) return { month: null, deleted: 0 };

	// 途中まで消した翌日にもここを通る。ファイルがもうあるなら、作り直さない。
	const key = archiveKey(month);
	if (!(await files.get(key))) {
		const rows = await sql(
			`SELECT id, type, processed_at FROM stripe_events
			 WHERE strftime('%Y-%m', processed_at, 'unixepoch') = ?1 ORDER BY processed_at, id`,
			[month],
		);
		const text = rows.map((row) => `${JSON.stringify(row)}\n`).join("");
		await files.putAll([{ key, parts: [new TextEncoder().encode(text)] }]);
	}

	// 消してよいのは、R2 から読み戻せた行だけ。
	const saved = new TextDecoder().decode((await files.get(key)) ?? new Uint8Array());
	const ids = saved
		.split("\n")
		.filter(Boolean)
		.map((line) => (JSON.parse(line) as OldEvent).id);
	const deleted = await sql(
		`DELETE FROM stripe_events WHERE id IN (
		   SELECT id FROM stripe_events WHERE id IN (SELECT value FROM json_each(?1))
		   LIMIT CAST(?2 AS INTEGER)
		 ) RETURNING id`,
		[JSON.stringify(ids), String(ROWS_PER_DAY)],
	);
	return { month, deleted: deleted.length };
}
