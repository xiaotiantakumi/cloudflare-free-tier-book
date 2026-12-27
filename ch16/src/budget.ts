import { env } from "cloudflare:workers";
import { quotaDay } from "./limits.ts";

/** D1 に書く行の1日の枠（無料プラン）。 */
export const ROWS_PER_DAY = 100_000;
/** 全体の残りが1割を切ったら、枠を多く使う書き込みを止める。 */
export const BRAKE_AT = 0.9;
/** 機能ごとの取り分。ここに無い操作（支払いの通知など）は止めない。 */
export const SHARES: Record<string, number> = { answer: 60_000, signup: 10_000 };

export type Meter = { sample: number; random: () => number };
/** 10回に1回だけ、10倍にして足す。数えるための書き込みを減らす。 */
export const METER: Meter = { sample: 10, random: Math.random };

/** 書いたあとで呼ぶ。rows は、D1 が答えた meta.rows_written。 */
export async function record(op: string, rows: number, meter = METER): Promise<void> {
	if (rows === 0 || meter.random() >= 1 / meter.sample) return;
	await env.DB.prepare(
		`INSERT INTO usage (day, op, rows_written) VALUES (?1, ?2, ?3)
		 ON CONFLICT DO UPDATE SET rows_written = rows_written + excluded.rows_written`,
	)
		.bind(quotaDay(), op, rows * meter.sample)
		.run();
}

export async function usedToday(): Promise<Record<string, number>> {
	const { results } = await env.DB.prepare("SELECT op, rows_written FROM usage WHERE day = ?")
		.bind(quotaDay())
		.all<{ op: string; rows_written: number }>();
	return Object.fromEntries(results.map((row) => [row.op, row.rows_written]));
}

/** この操作を、今日まだ受け付けるか。 */
export async function allowed(op: string): Promise<boolean> {
	const share = SHARES[op];
	if (share === undefined) return true;
	const used = await usedToday();
	const total = Object.values(used).reduce((sum, rows) => sum + rows, 0);
	return total < ROWS_PER_DAY * BRAKE_AT && (used[op] ?? 0) < share;
}
