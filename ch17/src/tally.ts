import { env } from "cloudflare:workers";
import { toKind } from "./kinds.ts";

/** 1種類で1日に書く行の上限。失敗を大量に起こされても、書く枠は食い尽くされない。 */
export const CAP = 1000;

export const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

/** 失敗を1件数える。戻り値は、書いた行の数。 */
export async function tally(name: string, time = Date.now(), cap = CAP): Promise<number> {
	const { meta } = await env.DB.prepare(
		`INSERT INTO failures (day, kind, n) VALUES (?1, ?2, 1)
		 ON CONFLICT DO UPDATE SET n = n + 1 WHERE n < ?3`,
	)
		.bind(dayOf(time), toKind(name), cap)
		.run();
	return meta.rows_written;
}
