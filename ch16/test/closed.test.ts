import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { allowed, METER, record } from "../src/budget.ts";
import worker from "../src/index.ts";
import { nextReset } from "../src/limits.ts";
import { signup } from "../src/signup.ts";

const always = { sample: 10, random: () => 0 };
const post = (path: string, body: object, key?: string) =>
	exports.default.fetch(`https://drill.test${path}`, {
		method: "POST",
		body: JSON.stringify(body),
		headers: key ? { Authorization: `Bearer ${key}` } : {},
	});

beforeEach(async () => {
	await env.DB.batch(
		["users", "answers", "access", "usage"].map((name) => env.DB.prepare(`DELETE FROM ${name}`)),
	);
	await env.DB.prepare("UPDATE counters SET value = 0").run();
});
afterEach(() => vi.restoreAllMocks());

function breakD1(kind: "read" | "write") {
	vi.spyOn(env.DB, "prepare").mockImplementation(() => {
		throw new Error(`D1_ERROR: Your account has exceeded D1's free tier daily row ${kind} limit.`);
	});
}

test.each(["read", "write"] as const)("%s の枠が尽きたら、再開の時刻を返す", async (kind) => {
	breakD1(kind);
	const response = await exports.default.fetch("https://drill.test/api/today");
	expect(response.status).toBe(503);
	expect(await response.json()).toMatchObject({ error: "closed_until" });
});

test("再開は、次の UTC の0時", () => {
	expect(nextReset(Date.parse("2026-12-26T15:00:00Z"))).toBe("2026-12-27T00:00:00.000Z");
});

test("残りが1割を切ったら、回答の保存を止め、読むほうと支払いは通す", async () => {
	await record("answer", 50_000, always);
	await record("signup", 4000, { sample: 1, random: () => 0 });
	expect(await allowed("answer")).toBe(false); // 50,000×10 は取り分を超える
	await env.DB.prepare("DELETE FROM usage").run();
	await record("other", 9000, always);
	expect((await post("/api/answer", { userId: "u1", questionId: "q1" })).status).toBe(503);
	expect((await exports.default.fetch("https://drill.test/api/today")).status).toBe(200);
	expect((await post("/api/notify", { userId: "u1", paidUntil: 1 }, "test-key")).status).toBe(200);
});

test("支払いの知らせも数えるので、合計が9割に届くと回答の保存が止まる", async () => {
	await record("answer", 5900, always);
	await record("signup", 900, always);
	await record("notify", 2199, always);
	expect(await allowed("answer")).toBe(true); // 89,990行。取り分にも、9割にも届いていない
	vi.spyOn(METER, "random").mockReturnValue(0);
	const response = await post("/api/notify", { userId: "u1", paidUntil: 1 }, "test-key");
	expect(response.status).toBe(200);
	expect(await allowed("answer")).toBe(false);
	// 止めるのは回答と登録だけ。支払いの知らせは通す
	expect((await post("/api/notify", { userId: "u2", paidUntil: 1 }, "test-key")).status).toBe(200);
});

test("機能ごとの取り分", async () => {
	await record("signup", 1000, always);
	expect(await allowed("signup")).toBe(false);
	expect(await allowed("answer")).toBe(true);
});

test("数えるのは、抽選に当たった回だけ。当たったら10倍", async () => {
	await record("answer", 1, { sample: 10, random: () => 0.5 });
	await record("answer", 1, { sample: 10, random: () => 0.05 });
	const row = await env.DB.prepare("SELECT rows_written FROM usage").first<number>("rows_written");
	expect(row).toBe(10);
});

test("上限で新しい登録だけを止める。いる人は通る", async () => {
	const results = await Promise.all(["a", "b", "c", "d", "e"].map((id) => signup(id, 3)));
	expect(results.filter((r) => r.result === "ok")).toHaveLength(3);
	expect(results.filter((r) => r.result === "full")).toHaveLength(2);
	expect((await signup("a", 3)).result).toBe("already");
	const count = await env.DB.prepare("SELECT value FROM counters").first<number>("value");
	expect(count).toBe(3);
});

test("同じ人の登録が2つ同時に届いても、満員とは答えない", async () => {
	const results = await Promise.all([signup("z", 100), signup("z", 100)]);
	expect(results.map(({ result }) => result).sort()).toEqual(["already", "ok"]);
	const count = await env.DB.prepare("SELECT value FROM counters").first<number>("value");
	expect(count).toBe(1);
});

test("通知の受け口が失敗しても、突き合わせで権利が戻る", async () => {
	breakD1("write");
	const lost = await post("/api/notify", { userId: "u1", paidUntil: 2_000_000_000 }, "test-key");
	expect(lost.status).toBe(503);
	vi.restoreAllMocks();
	const rows = () => env.DB.prepare("SELECT paid_until FROM access").first<number>("paid_until");
	expect(await rows()).toBeNull();
	await worker.scheduled();
	expect(await rows()).toBe(2_000_000_000);
});
