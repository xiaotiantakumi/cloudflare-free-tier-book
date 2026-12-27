// 枠の帳簿。Worker からも手元のコマンドからも、同じ D1 の表に書く。

/** SQL を1つ流して、行を返す関数。値は文字列だけにする（cf d1 raw が文字列しか受け取らないため）。 */
export type Row = Record<string, string | number | null>;
export type Sql = (sql: string, params: string[]) => Promise<Row[]>;

export class QuotaFull extends Error {
	constructor(kind: string, wanted: number, limit: number) {
		super(`${kind}: あと${wanted}回を足すと、1日${limit}回の上限を超えます`);
	}
}

/** 枠の1日。UTC の0時、日本の朝9時に変わる。 */
export function quotaDay(time = Date.now()): string {
	return new Date(time).toISOString().slice(0, 10);
}

export async function usedToday(sql: Sql, kind: string): Promise<number> {
	const [row] = await sql("SELECT used FROM quota_usage WHERE day = ?1 AND kind = ?2", [
		quotaDay(),
		kind,
	]);
	return Number(row?.used ?? 0);
}

/** 使う前に、使う分の枠を取る。上限を超えるなら1回分も取らずに失敗する。 */
export async function reserve(sql: Sql, kind: string, count: number, limit: number): Promise<void> {
	if (count === 0) return;
	const rows = await sql(
		`INSERT INTO quota_usage (day, kind, used)
		 SELECT ?1, ?2, CAST(?3 AS INTEGER) WHERE CAST(?3 AS INTEGER) <= CAST(?4 AS INTEGER)
		 ON CONFLICT DO UPDATE SET used = used + excluded.used
		 WHERE used + excluded.used <= CAST(?4 AS INTEGER)
		 RETURNING used`,
		[quotaDay(), kind, String(count), String(limit)],
	);
	if (rows.length === 0) throw new QuotaFull(kind, count, limit);
}
