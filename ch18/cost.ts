// アクセスが増えたときの Cloudflare の月額を計算する。契約も測定もしていない、計算だけのスクリプト。
// 使い方: node cost.ts [--calls 22] [--cpu 3] [--domain 0] ...（node cost.ts --help）
import { parseArgs } from "node:util";

/** 公式の単価と込みの量（2026-12-26 の控え）。変わったらここを直す。 */
const FREE = { calls: 100_000, reads: 5_000_000, writes: 100_000 }; // 1日
const PAID = {
	baseUsd: 5,
	calls: 10_000_000, // ここからの4つは月の込み分
	cpuMs: 30_000_000,
	reads: 25_000_000_000,
	writes: 50_000_000,
	usdPerMillionCalls: 0.3,
	usdPerMillionCpuMs: 0.02,
	usdPerMillionReads: 0.001,
	usdPerMillionWrites: 1,
	storageGb: 5, // D1 の保存の込み分
	usdPerGbMonth: 0.75,
};
const R2 = { freeGb: 10, freeA: 1, freeB: 10, usdPerGb: 0.0185, usdA: 4.5, usdB: 0.36 };
const DAYS = 30;

export const DEFAULTS = {
	calls: 22, // 1人が1日に Worker を呼び出す回数（第4章の手元の実測）
	reads: 172, // 1人が1日に D1 で読む行数（同）
	writes: 20, // 1人が1日に D1 へ書く行数（同）
	cpu: 3, // 呼び出し1回の平均 CPU 時間（ms）。仮定（公開先で41回測ると平均2.6）
	fx: 160, // 1ドルの円。仮の値
	price: 500, // 月額の会費（円）
	card: 3.6, // Stripe のカード手数料（%）
	billing: 0.7, // Stripe Billing の手数料（%）
	tax: 10, // 手数料にかかる消費税（%）
	domain: 0, // 独自ドメインの年額（ドル）。自分の額を入れる
	"row-bytes": 60, // 記録1行の保存の大きさ（バイト）。storage.ts の手元の値
	"keep-days": 90, // 解答の記録を残す日数
};
export type Input = typeof DEFAULTS;

/** 無料の枠で持つ1日の人数。 */
export function freeUsers(i: Input): number {
	return Math.floor(Math.min(FREE.calls / i.calls, FREE.reads / i.reads, FREE.writes / i.writes));
}

const over = (used: number, included: number, usdPerMillion: number) =>
	(Math.max(0, used - included) / 1_000_000) * usdPerMillion;

/** 有料プランの月額の内訳（ドル）。users は1日に使う人の数。保存は含めない。 */
export function paid(users: number, i: Input) {
	const calls = users * i.calls * DAYS;
	const parts = {
		base: PAID.baseUsd,
		calls: over(calls, PAID.calls, PAID.usdPerMillionCalls),
		cpu: over(calls * i.cpu, PAID.cpuMs, PAID.usdPerMillionCpuMs),
		reads: over(users * i.reads * DAYS, PAID.reads, PAID.usdPerMillionReads),
		writes: over(users * i.writes * DAYS, PAID.writes, PAID.usdPerMillionWrites),
		domain: i.domain / 12,
	};
	const total = Object.values(parts).reduce((sum, value) => sum + value, 0);
	return { ...parts, total, monthlyCalls: calls };
}

/** その人数のときの月額（円）。無料の枠に収まるなら、ドメイン代だけ。 */
export function monthlyYen(users: number, i: Input): number {
	const usd = users <= freeUsers(i) ? i.domain / 12 : paid(users, i).total;
	return usd * i.fx;
}

/** 月の予算（円）に収まる最大の人数。二分探索。予算が固定費に足りなければ null。 */
export function maxUsers(yen: number, i: Input): number | null {
	const fits = (users: number) => paid(users, i).total * i.fx <= yen + 1e-6;
	if (!fits(0)) return null;
	let low = 0;
	let high = 1_000_000_000;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (fits(mid)) low = mid;
		else high = mid - 1;
	}
	return low;
}

export function netPerMember(i: Input): number {
	return i.price * (1 - ((i.card + i.billing) / 100) * (1 + i.tax / 100));
}

/** D1 の記録の大きさ（GB）と、その保存の月額（ドル）。 */
export function storage(users: number, i: Input) {
	// 1人が1日に10問を開くと、1問1行で10行が増える。
	const gb = (users * 10 * i["keep-days"] * i["row-bytes"]) / 1e9;
	return { gb, usd: Math.max(0, gb - PAID.storageGb) * PAID.usdPerGbMonth };
}

/** 消さずにためたとき、指定の大きさに届くまでの日数。 */
export function daysUntil(bytes: number, users: number, i: Input): number {
	return Math.floor(bytes / (users * 10 * i["row-bytes"]));
}

/** R2 の月額（ドル）。gb は保存、a と b は操作の回数（100万回単位）。使用量は切り上げ。 */
export function r2Usd(gb: number, a = 0, b = 0): number {
	return (
		Math.max(0, Math.ceil(gb) - R2.freeGb) * R2.usdPerGb +
		Math.max(0, Math.ceil(a) - R2.freeA) * R2.usdA +
		Math.max(0, Math.ceil(b) - R2.freeB) * R2.usdB
	);
}

const num = (n: number) => Math.round(n).toLocaleString("en-US");
// 0.185 が 0.18 に化けないように、ごくわずかに足してから四捨五入する。
const usd = (n: number) => `$${(Math.round(n * 100 + 1e-6) / 100).toFixed(2)}`;

export function report(i: Input): string {
	const net = netPerMember(i);
	const lines = [
		"計算だけの値です。契約も測定もしていません。",
		`前提: 1人1日 呼び出し${i.calls}回・読む${i.reads}行・書く${i.writes}行、CPU ${i.cpu}ms、1ドル${i.fx}円、ドメイン年$${i.domain}`,
		`無料の枠で持つ人数: ${num(freeUsers(i))}人/日`,
		"",
		"[人数ごとの月額]",
		"  人/日 | 月の呼び出し | 月額 | 円",
	];
	for (const users of [freeUsers(i), 15_000, 20_000, 30_000, 50_000, 100_000]) {
		const free = users <= freeUsers(i);
		const dollars = monthlyYen(users, i) / i.fx;
		lines.push(
			`  ${num(users)} | ${num(users * i.calls * DAYS)} | ${free && dollars === 0 ? "無料の枠" : usd(dollars)} | ${num(dollars * i.fx)}円`,
		);
	}
	for (const yen of [2000, 5000]) {
		const users = maxUsers(yen, i);
		lines.push("", `[月${num(yen)}円の予算]`);
		if (users === null) {
			lines.push("  固定費に足りません");
			continue;
		}
		const p = paid(users, i);
		lines.push(
			`  持つ人数: ${num(users)}人/日（月の呼び出し ${num(p.monthlyCalls)}回）`,
			`  固定費 ${usd(p.base)}、ドメイン ${usd(p.domain)}`,
			`  超過: 呼び出し ${usd(p.calls)}、CPU ${usd(p.cpu)}、D1 読む ${usd(p.reads)}、D1 書く ${usd(p.writes)}`,
			`  合計 ${usd(p.total)}（${num(p.total * i.fx)}円）。まかなう会員数 ${Math.ceil(yen / net)}人`,
		);
	}
	lines.push("", `[D1 の保存（記録を${i["keep-days"]}日残す。上の月額に含めていない）]`);
	for (const users of [15_000, 50_000, 100_000]) {
		const s = storage(users, i);
		lines.push(
			`  ${num(users)}人/日: ${s.gb.toFixed(1)}GB、追加 ${usd(s.usd)}。消さないと ${num(daysUntil(10e9, users, i))}日で1個の上限10GB`,
		);
	}
	lines.push(
		`  無料の枠: ${num(freeUsers(i))}人/日で記録を消さないと、${num(daysUntil(500e6, freeUsers(i), i))}日で1個の上限500MB`,
		"",
		"[R2 を無料の枠より多く使った場合（保存は値上げ後の単価）]",
		...[20, 50, 100].map((gb) => `  保存 ${gb}GB: 月${usd(r2Usd(gb))}`),
		`  書き込みの操作が 1,000,001回: 月${usd(r2Usd(0, 1.000001))}`,
		`  読み取りの操作が 1,100万回: 月${usd(r2Usd(0, 0, 11))}`,
		"",
		"[会費でまかなう会員数]",
		...[800, 2000, 5000].map((yen) => `  月${num(yen)}円: ${Math.ceil(yen / net)}人`),
	);
	return lines.join("\n");
}

export function parse(args: string[]): Input {
	const options = Object.fromEntries(
		Object.keys(DEFAULTS).map((key) => [key, { type: "string" as const }]),
	);
	const { values } = parseArgs({ args, options });
	const input = { ...DEFAULTS };
	for (const [key, text] of Object.entries(values)) {
		const value = Number(text);
		// ドメイン代は 0 でよい。ほかは 0 を通すと割り算が壊れる。
		const ok = Number.isFinite(value) && (key === "domain" ? value >= 0 : value > 0);
		if (!ok || String(text).trim() === "") {
			throw new Error(`--${key} は${key === "domain" ? "0以上の数" : "正の数"}にしてください: ${text}`);
		}
		input[key as keyof Input] = value;
	}
	return input;
}

if (process.argv[1]?.endsWith("cost.ts")) {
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
