import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Browser, deliver, fake, fakeStripe, notification, signed } from "./helpers.ts";

/** D1 に置いてよい列の全部。増やすときは、ここに書き足す理由を考える。 */
const ALLOWED = {
	users: ["id", "status", "created_at"],
	plays: ["user_id", "day", "question_id", "correct"],
	customers: ["user_id", "customer_id", "created_at"],
	subscriptions: ["id", "user_id", "status", "access_until", "refunded", "rev", "synced_at"],
	progress: ["user_id", "topic", "answered", "correct"],
	settings: ["name", "value"],
	ai_usage: ["day", "who", "used"],
	stripe_events: ["id", "type", "processed_at"],
	quota_usage: ["day", "kind", "used"],
	note_reads: ["slug", "user_id"],
	r2_objects: ["key", "size"],
	r2_total: ["id", "bytes", "cap"],
};

async function tables(): Promise<string[]> {
	const { results } = await env.DB.prepare(
		"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' AND name <> 'd1_migrations'",
	).all<{ name: string }>();
	return results.map(({ name }) => name);
}

async function dump(): Promise<string> {
	const contents = [];
	for (const name of await tables()) {
		contents.push((await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results);
	}
	return JSON.stringify(contents);
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("持たないと決めたもの", () => {
	it("D1 の列は、決めた一覧と同じ", async () => {
		const actual: Record<string, string[]> = {};
		for (const name of await tables()) {
			const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?)")
				.bind(name)
				.all<{ name: string }>();
			actual[name] = results.map((column) => column.name);
		}
		expect(actual).toEqual(ALLOWED);
	});

	it("ログインからログアウトまで使っても、D1 とログに個人情報とトークンが残らない", async () => {
		const logs: string[] = [];
		for (const level of ["log", "info", "warn", "error", "debug"] as const) {
			vi.spyOn(console, level).mockImplementation((...args) => {
				logs.push(JSON.stringify(args.map((arg) => (arg instanceof Error ? arg.stack : arg))));
			});
		}
		const secrets = new Set(["test-user@example.com", "試験", "太郎"]);
		const browser = new Browser();
		// 目印の Cookie は値がいつも 1 なので、探す対象から外す
		const remember = () =>
			browser.cookies.forEach((value, name) => name !== "signed_in" && secrets.add(value));

		// ログインの往復。URL に付くコードと state も覚えておく
		const start = await browser.request("/auth/login");
		remember();
		const back = await browser.request(start.headers.get("Location")!);
		const callback = new URL(back.headers.get("Location")!);
		callback.searchParams.forEach((value) => secrets.add(value));
		await browser.request(callback.href);
		remember();

		// ふつうの利用、期限切れの更新、偽物、相手の不調、使い回したコード
		await browser.open("q01");
		await browser.answer("q01", 2);
		browser.cookies.set("__Host-at", await signed({}, -60));
		remember();
		await browser.request("/api/me");
		remember();
		browser.cookies.set("__Host-at", await signed({}, -60));
		await fake("set", { failWith: 503 });
		await browser.request("/api/me");
		await fake("set", { failWith: 0 });
		const stranger = new Browser();
		stranger.cookies.set("__Host-at", await signed({ client_id: "client_other" }));
		stranger.cookies.forEach((value) => secrets.add(value));
		await stranger.request("/api/me");
		await stranger.request(callback.href);
		await browser.post("/auth/logout");

		const stored = await dump();
		expect(stored).toContain("user_A"); // 探し方が間違っていないことの確認
		expect(logs.length).toBeGreaterThanOrEqual(4);
		for (const secret of secrets) {
			expect(stored).not.toContain(secret);
			expect(logs.join("\n")).not.toContain(secret);
		}
		// 偽の発行者が出す更新用トークンは refresh_1 のような形
		expect(stored + logs.join("\n")).not.toMatch(/refresh_\d/);
		// 利用者 ID も、ログには出さない
		expect(logs.join("\n")).not.toContain("user_A");
	});

	it("支払い画面で入れた氏名とメールアドレスも、D1 とログに残らない", async () => {
		const logs: string[] = [];
		for (const level of ["log", "warn", "error"] as const) {
			vi.spyOn(console, level).mockImplementation((...args) => {
				logs.push(JSON.stringify(args));
			});
		}
		const browser = new Browser();
		await browser.login();
		const response = await browser.checkout();
		const session = response.headers.get("Location")!.split("/").at(-1);
		const { id } = await fakeStripe("complete", { session });
		// 支払い画面の記録を読み直す道と、通知の道の両方を通す
		expect((await browser.checkout()).status).toBe(409);
		await deliver(notification("v1.customer.subscription.created", id));
		await deliver(notification("v1.charge.dispute.created", "dp_1"));

		const everything = (await dump()) + logs.join("\n");
		expect(everything).toContain(id);
		for (const secret of ["payer@example.com", "支払", "花子"]) {
			expect(everything).not.toContain(secret);
		}
	});
});
