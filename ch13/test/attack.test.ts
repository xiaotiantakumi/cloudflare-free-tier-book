// 自分のアプリを、手元で攻撃する側から試す。公開した住所や、よそのサービスには向けない。
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
	Browser,
	deliver,
	fake,
	fakeStripe,
	fakeTurnstile,
	humanToken,
	notification,
	ORIGIN,
	signature,
	signed,
} from "./helpers.ts";

let counter = 0;

async function member() {
	const userId = `user_attack${++counter}`;
	await fake("set", { userId });
	const browser = new Browser();
	await browser.login();
	return { browser, userId };
}

const rows = async (sql: string) => (await env.DB.prepare(sql).all()).results;
const send = (method: string, path: string, headers = {}, body?: string) =>
	exports.default.fetch(new Request(ORIGIN + path, { method, headers, body, redirect: "manual" }));

/** 画面から呼ぶ、書き込みのある入口の全部。 */
const WRITES = [
	"/auth/logout",
	"/api/questions/open",
	"/api/questions/answer",
	"/api/ask",
	"/api/billing/checkout",
	"/api/billing/refresh",
	"/api/billing/portal",
	"/api/account/delete",
];

beforeEach(async () => {
	await fakeTurnstile("set", { failWith: 0 });
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("他人の ID を指定する", () => {
	it("問題を開くときに他人の ID を付けても、減るのは自分の枠", async () => {
		const victim = await member();
		const attacker = await member();
		await attacker.browser.request(`/api/questions/open?user_id=${victim.userId}`, {
			method: "POST",
			headers: { Origin: ORIGIN, "X-User-Id": victim.userId },
			body: JSON.stringify({ ids: ["q01"], userId: victim.userId, user_id: victim.userId }),
		});
		expect(await rows(`SELECT user_id FROM plays WHERE user_id LIKE 'user_attack%'`)).toEqual([
			{ user_id: attacker.userId },
		]);
	});

	it("退会で他人の ID を送っても、消えるのは自分だけ", async () => {
		const victim = await member();
		const attacker = await member();
		await attacker.browser.send("/api/account/delete", { userId: victim.userId });
		const users = await rows("SELECT id, status FROM users WHERE id LIKE 'user_attack%'");
		expect(users).toContainEqual({ id: victim.userId, status: "active" });
		expect(users).not.toContainEqual({ id: attacker.userId, status: "active" });
	});
});

describe("別サイトから操作を送らせる", () => {
	it.each(WRITES)("%s は、出どころが違えば 403", async (path) => {
		for (const origin of ["https://evil.example", "null", `${ORIGIN}.evil.example`, undefined]) {
			const response = await send("POST", path, origin && { Origin: origin });
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ error: "bad_origin" });
		}
	});

	it("リンクや画像で開かせても（GET）、書き込みの入口は動かない", async () => {
		const { browser, userId } = await member();
		for (const path of WRITES) expect((await browser.request(path)).status).toBe(404);
		expect(await rows(`SELECT status FROM users WHERE id = '${userId}'`)).toEqual([
			{ status: "active" },
		]);
	});
});

describe("戻り先をすり替える", () => {
	it.each([
		"https://evil.example/",
		"//evil.example/",
		"/\\evil.example/",
		"\\\\evil.example",
		"/%09/evil.example",
		"javascript:alert(1)",
		"data:text/html,x",
		`${ORIGIN}@evil.example/`,
		`${ORIGIN}.evil.example/`,
		"http://drill.test/",
	])("%s は、自分のアプリの中に戻る", async (target) => {
		const response = await new Browser().login(target);
		expect(new URL(response.headers.get("Location")!).origin).toBe(ORIGIN);
	});
});

describe("未ログインで連打する", () => {
	/** ログインしていない人が、ブラウザを使わずに送れるもの。 */
	const FLOOD: [string, string, Record<string, string>, string?][] = [
		["GET", "/api/me", {}],
		["GET", "/api/progress", {}],
		["GET", "/api/progress?before=x", {}],
		["GET", "/api/nothing", {}],
		["GET", "/auth/login", {}],
		["GET", "/auth/callback?code=x&state=y", {}],
		["GET", "/api/me", { Cookie: "__Host-at=x.y.z; __Host-rt=broken" }],
		["POST", "/auth/logout", { Origin: ORIGIN }],
		["POST", "/api/questions/open", { Origin: ORIGIN }, '{"ids":["q01"]}'],
		["POST", "/api/questions/answer", { Origin: ORIGIN }, '{"answers":{"q01":0}}'],
		["POST", "/api/ask", { Origin: ORIGIN }, '{"id":"q01","text":"なぜですか","human":"x"}'],
		["POST", "/api/billing/refresh", { Origin: ORIGIN }],
		["POST", "/api/billing/checkout", { Origin: ORIGIN }],
		["POST", "/api/billing/portal", { Origin: ORIGIN }],
		["POST", "/api/account/delete", { Origin: ORIGIN }],
		["POST", "/api/stripe/webhook", { "Stripe-Signature": "t=1,v1=00" }, "{}"],
	];

	it("どの入口に何度送っても、D1 には1度も聞かない", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const prepare = vi.spyOn(env.DB, "prepare");
		for (let i = 0; i < 20; i++) {
			for (const [method, path, headers, body] of FLOOD) await send(method, path, headers, body);
		}
		expect(prepare).not.toHaveBeenCalled();
	});

	it("署名のでたらめな JWT を1つずつ変えて送っても、D1 にも WorkOS にも聞かない", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		await send("GET", "/api/me", { Cookie: `__Host-at=${await signed()}` }); // 鍵を取らせておく
		const before = (await fake("stats")).jwksRequests;
		const prepare = vi.spyOn(env.DB, "prepare");
		const [head, body] = (await signed()).split(".");
		for (let i = 0; i < 50; i++) {
			const token = `${head}.${body}.${btoa(`fake${i}`.repeat(40)).replaceAll("=", "")}`;
			const response = await send("GET", "/api/me", { Cookie: `__Host-at=${token}` });
			expect(response.status).toBe(401);
		}
		expect(prepare).not.toHaveBeenCalled();
		expect((await fake("stats")).jwksRequests).toBe(before);
	});
});

describe("ログインした人が、でたらめを送る", () => {
	it("ない問題と、おかしな解答は、D1 に聞く前に断る", async () => {
		const { browser } = await member();
		const prepare = vi.spyOn(env.DB, "prepare");
		for (let i = 0; i < 100; i++) {
			expect((await browser.open("q01", `x${i}`)).status).toBe(404);
		}
		expect((await browser.answer("q01", 99)).status).toBe(400);
		expect(prepare).not.toHaveBeenCalled();
	});

	it("大きな本文は、最後まで読まずに断る", async () => {
		const { browser } = await member();
		const CHUNK = new Uint8Array(16 * 1024).fill(0x20);
		/** 長さを名乗らずに、16KB ずつ流し込む。どこまで読まれたかを数える。 */
		const flood = async (path: string, headers = {}) => {
			let sent = 0;
			const body = new ReadableStream<Uint8Array>({
				pull(controller) {
					if (sent >= 200) return controller.close();
					sent++;
					controller.enqueue(CHUNK);
				},
			});
			const response = await browser.request(path, {
				method: "POST",
				headers: { Origin: ORIGIN, ...headers },
				body,
			});
			return { status: response.status, sent };
		};
		const answer = await flood("/api/questions/answer");
		expect(answer.status).toBe(400);
		expect(answer.sent).toBeLessThan(10);
		const webhook = await flood("/api/stripe/webhook", { "Stripe-Signature": "t=1,v1=00" });
		expect(webhook.status).toBe(413);
		expect(webhook.sent).toBeLessThan(10);
	});
});

describe("偽の通知を送る", () => {
	it("自分の契約が有効だと書いた通知を送っても、署名がなければ何も起きない", async () => {
		const { browser } = await member();
		const prepare = vi.spyOn(env.DB, "prepare");
		const payload = notification("v1.customer.subscription.created", "sub_1");
		const other = await signature(payload, { secret: "whsec_guess" });
		for (const header of ["", "t=1,v1=00", other]) {
			expect((await deliver(payload, header)).status).toBe(400);
		}
		expect(prepare).not.toHaveBeenCalled();
		prepare.mockRestore();
		expect((await (await browser.request("/api/me")).json<any>()).paid).toBe(false);
	});
});

describe("ボットが、支払いの入口を押し続ける", () => {
	const stripeCalls = async () => (await fakeStripe("state")).requests.length as number;

	it("印がない、でたらめ、別の画面用、別サイト用、使い回しは、D1 にも Stripe にも進まない", async () => {
		const { browser } = await member();
		const used = await humanToken();
		expect((await browser.checkout(used)).status).toBe(303);

		const before = await stripeCalls();
		const prepare = vi.spyOn(env.DB, "prepare");
		const bad = [
			"",
			"でたらめ",
			"x".repeat(3000),
			await humanToken({ action: "ask" }),
			await humanToken({ hostname: "evil.example" }),
			used,
		];
		for (const token of bad) {
			const response = await browser.checkout(token);
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ error: "human_check_failed" });
		}
		expect(prepare).not.toHaveBeenCalled();
		expect(await stripeCalls()).toBe(before);
	});

	it("印がない、長すぎるものは、Cloudflare にも確かめに行かない", async () => {
		const { browser } = await member();
		const before = (await fakeTurnstile("stats")).checks;
		await browser.checkout("");
		await browser.checkout("x".repeat(3000));
		expect((await fakeTurnstile("stats")).checks).toBe(before);
	});

	it("確かめる先が落ちている間は 503。通してしまわない", async () => {
		const { browser } = await member();
		const before = await stripeCalls();
		await fakeTurnstile("set", { failWith: 500 });
		expect((await browser.checkout()).status).toBe(503);
		expect(await stripeCalls()).toBe(before);
	});
});
