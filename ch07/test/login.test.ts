import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { safeReturnTo } from "../src/auth/routes.ts";
import { Browser, fake, ORIGIN, signed } from "./helpers.ts";

describe("ログインの往復", () => {
	it("ログインすると自分の ID が返り、D1 には ID と状態だけが残る", async () => {
		const browser = new Browser();
		const done = await browser.login("/today?from=mail");
		expect(done.status).toBe(303);
		expect(done.headers.get("Location")).toBe(`${ORIGIN}/today?from=mail`);

		const me = await browser.request("/api/me");
		expect(await me.json()).toEqual({ userId: "user_A", paid: false, left: 10, opened: [] });

		const { results } = await env.DB.prepare("SELECT * FROM users").all();
		expect(results).toEqual([{ id: "user_A", status: "active", created_at: expect.any(Number) }]);
	});

	it("Cookie は全部 __Host-・Secure・HttpOnly・SameSite 付きで、更新用のトークンは読めない", async () => {
		const browser = new Browser();
		await browser.login();
		// 画面が読む目印だけは別。値はいつも 1 で、だれのものかは分からない
		const [hint, ...lines] = browser.setCookieHeaders.toReversed();
		expect(hint).toBe("signed_in=1; Path=/; Max-Age=2592000; Secure; SameSite=Lax");
		expect(lines).toHaveLength(3);
		for (const line of lines) {
			expect(line).toMatch(
				/^__Host-\w+=[^;]*; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/,
			);
			expect(line).not.toContain("refresh_");
			expect(line.length).toBeLessThan(4096);
		}
	});

	it("自分が始めていないログインの戻りは受け付けない", async () => {
		const attacker = new Browser();
		const start = await attacker.request("/auth/login");
		const back = await attacker.request(start.headers.get("Location")!);
		const stolenCallback = back.headers.get("Location")!;

		// 別の人のブラウザで、攻撃者のコードが付いた URL を開かせる
		const victim = new Browser();
		const direct = await victim.request(stolenCallback);
		expect(direct.headers.get("Location")).toBe("/?login=failed");

		// 被害者が自分でもログインを始めていた場合は、state が合わない
		await victim.request("/auth/login");
		const mixed = await victim.request(stolenCallback);
		expect(mixed.headers.get("Location")).toBe("/?login=failed");
		expect(victim.cookies.size).toBe(0);
	});

	it("同じ戻り URL を2回開いても、2回目は通らない", async () => {
		const browser = new Browser();
		const start = await browser.request("/auth/login");
		const saved = new Map(browser.cookies);
		const back = await browser.request(start.headers.get("Location")!);
		const callback = back.headers.get("Location")!;
		expect((await browser.request(callback)).headers.get("Location")).toBe(`${ORIGIN}/`);

		browser.cookies = new Map(saved); // ログイン用の Cookie が残っていたとしても
		const log = vi.spyOn(console, "log");
		const again = await browser.request(callback);
		expect(again.headers.get("Location")).toBe("/?login=failed");
		// 画面には理由を出さない。ログでは、WorkOS が落ちているときと見分けられる。
		expect(log).toHaveBeenLastCalledWith({ event: "login_failed", reason: "exchange_failed" });
		browser.cookies = saved;
		await fake("set", { failWith: 503 });
		await browser.request(callback);
		await fake("set", { failWith: 0 });
		expect(log).toHaveBeenLastCalledWith({ event: "login_failed", reason: "workos_unavailable" });
		log.mockRestore();
	});

	it("利用を止めた人がログインし直しても、停止の印は消えない", async () => {
		const browser = new Browser();
		await env.DB.prepare("UPDATE users SET status = 'suspended'").run();
		await browser.login();
		expect((await browser.request("/api/me")).status).toBe(403);
		await env.DB.prepare("UPDATE users SET status = 'active'").run();
	});
});

describe("ログイン後の戻り先", () => {
	it.each([
		["/drill/12?x=1", "/drill/12?x=1"],
		["https:evil.example", "/evil.example"], // 自分のアプリの中のパスとして読まれる
		["/.//evil.example/", "//evil.example/"], // 同上。絶対 URL なので、よそへは行かない
		[null, "/"],
		["https://evil.example/", "/"],
		["//evil.example/", "/"],
		["/\\evil.example/", "/"],
		["\t//evil.example/", "/"],
		["javascript:alert(1)", "/"],
		[`${ORIGIN}.evil.example/`, "/"],
		[`${ORIGIN}@evil.example/`, "/"],
	])("%j を渡すと、自分のアプリの %j に戻る", (input, expected) => {
		expect(safeReturnTo(input)).toBe(ORIGIN + expected);
	});
});

describe("更新とログアウト", () => {
	it("期限が切れても、更新用のトークンで続けて使える", async () => {
		const browser = new Browser();
		await browser.login();
		browser.cookies.set("__Host-at", await expired());

		const before = browser.cookies.get("__Host-at");
		const me = await browser.request("/api/me");
		expect(me.status).toBe(200);
		expect(browser.cookies.get("__Host-at")).not.toBe(before);
	});

	it("WorkOS が落ちている間は 503 にして、ログイン状態を消さない", async () => {
		const browser = new Browser();
		await browser.login();
		browser.cookies.set("__Host-at", await expired());
		await fake("set", { failWith: 503 });
		const during = await browser.request("/api/me");
		await fake("set", { failWith: 0 });
		expect(during.status).toBe(503);
		expect(browser.setCookieHeaders).toEqual([]);
		expect((await browser.request("/api/me")).status).toBe(200);
	});

	it("更新の応答が途中で切れても 503 にして、ログイン状態を消さない", async () => {
		const browser = new Browser();
		await browser.login();
		browser.cookies.set("__Host-at", await expired());
		await fake("set", { cutBody: true });
		const during = await browser.request("/api/me");
		await fake("set", { cutBody: false });
		expect(during.status).toBe(503);
		expect(browser.setCookieHeaders).toEqual([]);
		expect((await browser.request("/api/me")).status).toBe(200);
	});

	it("別サイトから送られたログアウトは受け付けない", async () => {
		const browser = new Browser();
		await browser.login();
		expect((await browser.post("/auth/logout", "https://evil.example")).status).toBe(403);
		expect((await browser.request("/api/me")).status).toBe(200);
	});

	it("ログアウトすると Cookie が消え、更新もできなくなる", async () => {
		const browser = new Browser();
		await browser.login();
		const refresh = browser.cookies.get("__Host-rt")!;
		const out = await browser.post("/auth/logout");
		const location = new URL(out.headers.get("Location")!);
		expect(location.pathname).toBe("/user_management/sessions/logout");
		expect(browser.cookies.size).toBe(0);
		await browser.request(location.href);

		browser.cookies.set("__Host-rt", refresh);
		expect((await browser.request("/api/me")).status).toBe(401);
	});

	it("【残る弱点】ログアウト前に写し取られた JWT は期限まで通る。D1 で止めれば通らない", async () => {
		const browser = new Browser();
		await browser.login();
		const copied = browser.cookies.get("__Host-at")!;
		const out = await browser.post("/auth/logout");
		await browser.request(out.headers.get("Location")!);

		const thief = new Browser();
		thief.cookies.set("__Host-at", copied);
		expect((await thief.request("/api/me")).status).toBe(200);

		await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE id = 'user_A'").run();
		expect((await thief.request("/api/me")).status).toBe(403);
		await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = 'user_A'").run();
	});
});

function expired(): Promise<string> {
	return signed({}, -60);
}
