// 無料の枠で1日に何人持つか、どの枠が先に尽きるか、費用をまかなう会員数を出す。
// 使い方: node estimate.ts [--calls 20] [--cost 2000] ...（node estimate.ts --help）
import { parseArgs } from "node:util";

/** 無料プランの1日の枠。2026-12-26 に公式ページで確かめた値。変わったらここを直す。 */
export const FREE = { calls: 100_000, reads: 5_000_000, writes: 100_000 };

export const DEFAULTS = {
	calls: 20, // 1人が1日に Worker を呼び出す回数
	reads: 100, // 1人が1日に D1 で読む行数
	writes: 15, // 1人が1日に D1 へ書く行数
	price: 500, // 月額の会費（円）
	cost: 0, // まかないたい月の費用（円）。0円の構成なら 0
	card: 3.6, // Stripe のカード手数料（%）
	billing: 0.7, // Stripe Billing の手数料（%）
	tax: 10, // 手数料にかかる消費税（%）
};
export type Input = typeof DEFAULTS;

const LABELS = { calls: "Workers の呼び出し", writes: "D1 に書く行", reads: "D1 から読む行" };
type Quota = keyof typeof LABELS;

/** 枠ごとに「1日に何人で尽きるか」を、少ない順に並べる。先頭が先に尽きる枠。 */
export function freeCapacity(i: Input): { quota: Quota; users: number }[] {
	return (Object.keys(LABELS) as Quota[])
		.map((quota) => ({ quota, users: Math.floor(FREE[quota] / i[quota]) }))
		.sort((a, b) => a.users - b.users);
}

/** 会費1人分の手取り（円）。 */
export function netPerMember(i: Input): number {
	return i.price * (1 - ((i.card + i.billing) / 100) * (1 + i.tax / 100));
}

/** 月の費用をまかなうのに要る有料会員の数。 */
export function membersToCover(i: Input): number {
	return Math.ceil(i.cost / netPerMember(i));
}

const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function report(i: Input): string {
	const rows = freeCapacity(i);
	return [
		`1人1日の使用量: 呼び出し${num(i.calls)}回・読む${num(i.reads)}行・書く${num(i.writes)}行`,
		"",
		"無料の枠で持つ人数（1日に使う人の数）",
		...rows.map(
			(row, n) => `  ${LABELS[row.quota]}: ${num(row.users)}人${n === 0 ? "  ← 先に尽きる" : ""}`,
		),
		`  半分の余裕をみた目安: ${num(Math.floor(rows[0].users / 2))}人`,
		"",
		"呼び出し1回あたり（かっこ内は、枠を10万回で割った持ち分）",
		`  読む: ${num(i.reads / i.calls)}行（${num(FREE.reads / FREE.calls)}行）`,
		`  書く: ${num(i.writes / i.calls)}行（${num(FREE.writes / FREE.calls)}行）`,
		"",
		`会員1人の手取り: ${netPerMember(i).toFixed(2)}円（会費 ${num(i.price)}円）`,
		`月の費用 ${num(i.cost)}円をまかなう会員数: ${num(membersToCover(i))}人`,
	].join("\n");
}

export function parse(args: string[]): Input {
	const options = Object.fromEntries(
		Object.keys(DEFAULTS).map((key) => [key, { type: "string" as const }]),
	);
	const { values } = parseArgs({ args, options });
	const input = { ...DEFAULTS };
	for (const [key, text] of Object.entries(values)) {
		const value = Number(text);
		// 使用量や会費に 0 を通すと「無限人」が出る。費用だけは 0 を許す。
		const ok = Number.isFinite(value) && (key === "cost" ? value >= 0 : value > 0);
		if (!ok || String(text).trim() === "") {
			const rule = key === "cost" ? "0以上の数" : "正の数";
			throw new Error(`--${key} は${rule}にしてください: ${text}`);
		}
		input[key as keyof Input] = value;
	}
	return input;
}

if (process.argv[1]?.endsWith("estimate.ts")) {
	const args = process.argv.slice(2);
	if (args.includes("--help")) {
		for (const [key, value] of Object.entries(DEFAULTS)) console.log(`--${key}（既定 ${value}）`);
	} else {
		try {
			console.log(report(parse(args)));
		} catch (error) {
			console.error((error as Error).message);
			process.exitCode = 1;
		}
	}
}
