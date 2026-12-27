import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DEFAULTS,
	freeUsers,
	maxUsers,
	monthlyYen,
	netPerMember,
	paid,
	parse,
	r2Usd,
	storage,
} from "./cost.ts";

const cents = (n: number) => Math.round(n * 100 + 1e-6) / 100;

test("無料の枠は1日 4,545 人までで、月額は0円", () => {
	assert.equal(freeUsers(DEFAULTS), 4545);
	assert.equal(monthlyYen(4545, DEFAULTS), 0);
	assert.equal(monthlyYen(4546, DEFAULTS), 800);
});

test("公式の料金ページの例（月1,500万回、7ms）は 8 ドル", () => {
	const i = { ...DEFAULTS, calls: 1, cpu: 7, reads: 1, writes: 1 };
	assert.equal(cents(paid(500_000, i).total), 8);
});

test("人数ごとの月額", () => {
	assert.equal(cents(paid(15_000, DEFAULTS).total), 5);
	assert.equal(cents(paid(20_000, DEFAULTS).total), 6.15);
	assert.equal(cents(paid(30_000, DEFAULTS).total), 8.53);
	assert.equal(cents(paid(50_000, DEFAULTS).total), 13.28);
	assert.equal(cents(paid(100_000, DEFAULTS).total), 35.16);
});

test("予算の境目: 収まる最大の人数は、1人増やすと超える", () => {
	for (const yen of [800, 2000, 5000]) {
		const users = maxUsers(yen, DEFAULTS)!;
		assert.ok(paid(users, DEFAULTS).total * DEFAULTS.fx <= yen + 1e-6);
		assert.ok(paid(users + 1, DEFAULTS).total * DEFAULTS.fx > yen);
	}
	assert.equal(maxUsers(500, DEFAULTS), null);
});

test("R2 は使用量を切り上げる", () => {
	assert.equal(r2Usd(10, 1, 10), 0);
	assert.equal(r2Usd(0, 1.000001), 4.5);
	assert.equal(cents(r2Usd(10.1)), 0.02);
	assert.equal(cents(r2Usd(100)), 1.67);
});

test("保存は込みの5GB を超えた分だけ", () => {
	assert.equal(storage(50_000, DEFAULTS).usd, 0);
	assert.ok(storage(100_000, DEFAULTS).usd > 0);
});

test("会費500円の手取りと、おかしな入力", () => {
	assert.equal(netPerMember(DEFAULTS).toFixed(2), "476.35");
	assert.equal(parse(["--domain", "0"]).domain, 0);
	for (const args of [["--calls", "0"], ["--cpu=-1"], ["--fx="], ["--unknown", "1"]]) {
		assert.throws(() => parse(args), undefined, args.join(" "));
	}
});
