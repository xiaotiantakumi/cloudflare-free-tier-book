// R2 の1か月の請求額の計算。使い方: node bench/cost.ts <GB> <書く回数> <読む回数>
// 単価は2026年12月26日に確認。無料の分を引いてから、単位ごとに切り上げる。
const [gb = 0, writes = 0, reads = 0] = process.argv.slice(2).map(Number);
const MILLION = 1_000_000;
const units = (used: number, free: number, size: number) =>
	Math.ceil(Math.max(0, used - free) / size);

for (const [label, perGb] of [
	["2026年", 0.015],
	["2027年", 0.0185],
] as const) {
	const storage = units(gb, 10, 1) * perGb;
	const write = units(writes, MILLION, MILLION) * 4.5;
	const read = units(reads, 10 * MILLION, MILLION) * 0.36;
	console.log(
		`${label}の単価: 保存 $${storage.toFixed(3)} + 書く $${write.toFixed(2)} + 読む $${read.toFixed(2)} = $${(storage + write + read).toFixed(3)}`,
	);
}
