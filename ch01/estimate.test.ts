import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, freeCapacity, membersToCover, netPerMember, parse } from "./estimate.ts";

const first = (changes = {}) => freeCapacity({ ...DEFAULTS, ...changes })[0];

test("置き数字では、呼び出しの枠が先に尽きて 5,000 人", () => {
	assert.deepEqual(first(), { quota: "calls", users: 5000 });
});

test("第4章の実測の値では、呼び出しの枠が先に尽きて 4,545 人", () => {
	assert.deepEqual(first({ calls: 22, reads: 172, writes: 20 }), { quota: "calls", users: 4545 });
});

test("行が多い使い方では、先に尽きる枠が入れ替わる", () => {
	assert.equal(first({ writes: 40 }).quota, "writes");
	assert.equal(first({ reads: 2000 }).quota, "reads");
});

test("手取りは 500 円の会費で約 476 円。費用 0 円なら会員は 0 人", () => {
	assert.equal(netPerMember(DEFAULTS).toFixed(2), "476.35");
	assert.equal(membersToCover(DEFAULTS), 0);
	assert.equal(membersToCover({ ...DEFAULTS, cost: 2000 }), 5);
});

test("0、負の数、文字、空の値、知らない項目は受け付けない", () => {
	for (const args of [
		["--calls", "0"],
		["--reads=-5"],
		["--price", "abc"],
		["--cost=-1"],
		["--cost="],
		["--unknown", "1"],
	]) {
		assert.throws(() => parse(args), undefined, args.join(" "));
	}
	assert.equal(parse(["--cost", "0"]).cost, 0);
});
