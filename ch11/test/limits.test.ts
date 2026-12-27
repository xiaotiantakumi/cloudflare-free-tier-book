import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import worker from "../src/index.ts";
import { nextReset } from "../src/limits.ts";
import { addUser, Browser, deliver, fake, notification } from "./helpers.ts";

/** 公式の説明にある、無料の枠が尽きたときのエラー文。 */
const message = (kind: string) =>
	`D1_ERROR: Your account has exceeded D1's free tier daily row ${kind} limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.`;

/** D1 が、読むのも書くのも全部失敗する状態にする。 */
function exhaust(text = message("read")) {
	const broken = () => {
		throw new Error(text);
	};
	const statement: any = { bind: () => statement, first: broken, all: broken, run: broken };
	vi.spyOn(env.DB, "prepare").mockImplementation(() => statement);
	vi.spyOn(env.DB, "batch").mockImplementation(async () => broken());
	return vi.spyOn(console, "error").mockImplementation(() => {});
}

let counter = 0;
async function member() {
	const userId = `user_limit${++counter}`;
	await fake("set", { userId });
	const browser = new Browser();
	await browser.login();
	return { browser, userId };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("D1 の1日の枠が尽きたとき", () => {
	it.each(["read", "write"])("%s の枠が尽きると、画面に戻る時刻を返す", async (kind) => {
		const { browser } = await member();
		const errors = exhaust(message(kind));
		for (const response of [
			await browser.request("/api/me"),
			await browser.open("q01"),
			await browser.answer("q01", 2),
			await browser.request("/api/progress"),
		]) {
			expect(response.status).toBe(503);
			expect(await response.json()).toEqual({
				error: "closed_until",
				until: nextReset().toISOString(),
			});
		}
		expect(errors).toHaveBeenCalledWith({ event: "d1_daily_limit", kind });
	});

	it("戻るのは UTC の0時、日本時間の朝9時", () => {
		expect(nextReset(Date.parse("2026-12-26T23:59:59Z")).toISOString()).toBe(
			"2026-12-27T00:00:00.000Z",
		);
		expect(nextReset(Date.parse("2026-12-27T00:00:00Z")).toISOString()).toBe(
			"2026-12-28T00:00:00.000Z",
		);
	});

	it("停止した人かどうかを確かめられないときは、通さない", async () => {
		const { browser, userId } = await member();
		await addUser(userId, "suspended");
		exhaust();
		expect((await browser.open("q01")).status).toBe(503);
	});

	it("Stripe の通知には成功を返さない。枠が戻ってからの送り直しで処理できる", async () => {
		const payload = notification("v1.charge.dispute.created", "dp_limit");
		exhaust();
		expect((await deliver(payload)).status).toBe(503);
		vi.restoreAllMocks();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(await (await deliver(payload)).json()).toEqual({ result: "ok" });
	});

	it("ログインの戻りも失敗する。Cookie は渡さないので、朝にやり直せば入れる", async () => {
		const browser = new Browser();
		const start = await browser.request("/auth/login");
		const back = await browser.request(start.headers.get("Location")!);
		exhaust();
		const response = await browser.request(back.headers.get("Location")!);
		expect(response.status).toBe(503);
		expect(browser.cookies.has("__Host-at")).toBe(false);
	});

	it("でたらめな要求と、未ログインの要求は、D1 が止まっていても同じように断る", async () => {
		const { browser } = await member();
		exhaust();
		expect((await browser.open("x1")).status).toBe(404);
		expect((await new Browser().request("/api/me")).status).toBe(401);
	});

	it("定期実行は、最初の失敗で止まる", async () => {
		exhaust();
		await expect(worker.scheduled()).rejects.toThrow("daily row read");
	});

	it("枠とは関係のない失敗は try_again。中身の文は外に出さない", async () => {
		const { browser } = await member();
		exhaust("D1_ERROR: no such table: secret_name");
		const response = await browser.request("/api/me");
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "try_again" });
	});
});
