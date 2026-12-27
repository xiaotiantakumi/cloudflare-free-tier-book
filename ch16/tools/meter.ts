/** 残りの枠を並べる（O3）。自分で数えた D1 の行に、管理画面から書き写した値を足して出せる。
 *  cf d1 raw <ID> --local --sql "SELECT op, rows_written FROM usage WHERE day = date('now')" \
 *    | node tools/meter.ts requests=31000 rows_read=900000
 */
import { text } from "node:stream/consumers";

const LIMITS: Record<string, number> = {
	requests: 100_000,
	rows_read: 5_000_000,
	rows_written: 100_000,
	kv_write: 1000,
	neurons: 10_000,
};

export function table(counted: [string, number][], typed: string[]): string[] {
	const own = counted.reduce((sum, [, rows]) => sum + rows, 0);
	const values: [string, number][] = [
		["rows_written", own],
		...typed.map((arg): [string, number] => {
			const [name = "", value] = arg.split("=");
			return [name, Number(value)];
		}),
	];
	const lines = values.flatMap(([name, used]) => {
		const limit = LIMITS[name];
		if (!limit || !Number.isFinite(used)) return [];
		const rate = Math.round((used / limit) * 100);
		return [`${name}: ${used} / ${limit}（${rate}%）${rate >= 50 ? " ← 5割超え" : ""}`];
	});
	for (const [op, rows] of counted) lines.push(`  うち ${op}: ${rows} 行`);
	return lines;
}

if (import.meta.main) {
	const out = JSON.parse(await text(process.stdin)) as { results: { rows: [string, number][] } }[];
	console.log(table(out[0]?.results.rows ?? [], process.argv.slice(2)).join("\n"));
}
