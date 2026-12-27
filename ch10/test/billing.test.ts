import {
	createExecutionContext,
	createScheduledController,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { accessUntil } from "../src/billing/access.ts";
import { reconcile } from "../src/billing/reconcile.ts";
import worker from "../src/index.ts";
import { questions } from "../src/questions.ts";
import { Browser, deliver, fake, fakeStripe, notification, ORIGIN, signature } from "./helpers.ts";

const DAY = 24 * 60 * 60;
const nowInSeconds = () => Math.floor(Date.now() / 1000);
const rows = async (sql: string) => (await env.DB.prepare(sql).all()).results;
const paid = async (browser: Browser) =>
	(await (await browser.request("/api/me")).json<any>()).paid;
const updated = "v1.customer.subscription.updated";

let counter = 0;

/** 新しい利用者でログインし、支払い画面を開くところまで進める。 */
async function openCheckout() {
	const userId = `user_pay${++counter}`;
	await fake("set", { userId });
	const browser = new Browser();
	await browser.login();
	const response = await browser.checkout();
	const session = response.headers.get("Location")!.split("/").at(-1)!;
	return { browser, userId, session };
}

async function subscribed() {
	const member = await openCheckout();
	const subscription = await fakeStripe("complete", { session: member.session });
	await deliver(notification("v1.customer.subscription.created", subscription.id));
	return {
		...member,
		subscription: subscription.id as string,
		customer: subscription.customer as string,
	};
}

beforeEach(async () => {
	await fakeStripe("set", { failWith: 0, slowReads: [] });
	await fake("set", { failWith: 0 });
});

describe("支払いから権利が付くまで", () => {
	it("支払い画面には、サーバーが決めた利用者 ID と価格が渡る", async () => {
		const { userId, session } = await openCheckout();
		const { sessions } = await fakeStripe("state");
		const sent = sessions.find((s: any) => s.id === session);
		expect(sent.client_reference_id).toBe(userId);
		const [row] = await rows(`SELECT * FROM customers WHERE user_id = '${userId}'`);
		expect(row?.customer_id).toBe(sent.customer);
	});

	it("戻りページを開いただけでは有料にならず、通知が届くと有料になる", async () => {
		const { browser, session } = await openCheckout();
		const subscription = await fakeStripe("complete", { session });
		await browser.request("/billing.html");
		expect(await paid(browser)).toBe(false);
		expect((await browser.request("/api/progress")).status).toBe(403);

		const response = await deliver(
			notification("v1.customer.subscription.created", subscription.id),
		);
		expect(response.status).toBe(200);
		expect(await paid(browser)).toBe(true);
		expect((await browser.request("/api/progress")).status).toBe(200);
	});

	it("ボタンを同時に2回押しても、顧客は1人、支払い画面は1つ", async () => {
		await fake("set", { userId: "user_double" });
		const browser = new Browser();
		await browser.login();
		const before = (await fakeStripe("state")).customers;
		const [first, second] = await Promise.all([browser.checkout(), browser.checkout()]);
		expect((await fakeStripe("state")).customers).toBe(before + 1);
		expect(second.headers.get("Location")).toBe(first.headers.get("Location"));
	});

	it("支払い画面を閉じて押し直すと同じ画面に戻り、期限が切れていれば新しく作る", async () => {
		const { browser, session } = await openCheckout();
		const reopen = async () =>
			(await browser.checkout()).headers.get("Location")!.split("/").at(-1)!;
		expect(await reopen()).toBe(session);
		// 最初の支払いが済んでいない契約は「残っている」に数えない。同じ支払い画面で続けられる。
		const { sessions } = await fakeStripe("state");
		const { customer } = sessions.find(({ id }: any) => id === session);
		await fakeStripe("subscribe", { customer, status: "incomplete" });
		expect(await reopen()).toBe(session);
		await fakeStripe("update", { id: session, values: { status: "expired", url: null } });
		const next = await reopen();
		expect(next).not.toBe(session);
		expect(await reopen()).toBe(next);
	});

	it("払い終えて通知を待つ間に押し直しても、2つ目の契約は作らない", async () => {
		const { browser, session } = await openCheckout();
		await fakeStripe("complete", { session });
		expect((await browser.checkout()).status).toBe(409);
		expect(await paid(browser)).toBe(true);
	});

	it("有料会員は、もう一度契約できない", async () => {
		const { browser } = await subscribed();
		expect((await browser.checkout()).status).toBe(409);
	});

	it.each(["past_due", "unpaid", "paused", "active"])(
		"権利が切れても契約が %s で残っている人には、2つ目の契約を作らせず、管理画面へ送る",
		async (status) => {
			const { browser, subscription, customer } = await subscribed();
			const start = nowInSeconds() - 8 * DAY;
			const data = [{ current_period_start: start, current_period_end: start + 30 * DAY }];
			await fakeStripe("update", { id: subscription, values: { status, items: { data } } });
			await deliver(notification(updated, subscription));
			if (status === "active") {
				// 全額を返金したのに、解約を忘れた契約
				const { id } = await fakeStripe("refund", { subscription });
				await deliver(notification("v1.refund.created", id));
			}
			expect(await paid(browser)).toBe(false);

			const before = (await fakeStripe("state")).sessions.length;
			// 契約が残っているかを聞けなかったときに、「ない」とみなして新しい画面を作らない。
			await fakeStripe("set", { failWith: 500, failRoute: "GET /v1/subscriptions" });
			await browser.checkout().catch(() => undefined);
			await fakeStripe("set", { failWith: 0 });
			const response = await browser.checkout();
			expect(response.headers.get("Location")).toMatch(new RegExp(`/portal/${customer}$`));
			const { sessions, portals } = await fakeStripe("state");
			expect(sessions).toHaveLength(before);
			// カードを直して戻ってきたら、権利を聞き直すページを開く。
			expect(portals.at(-1).return_url).toBe(`${ORIGIN}/billing.html`);
		},
	);

	it("解約が済んだ人は、もう一度契約できる", async () => {
		const { browser, subscription } = await subscribed();
		await fakeStripe("update", { id: subscription, values: { status: "canceled" } });
		await deliver(notification("v1.customer.subscription.deleted", subscription));
		const response = await browser.checkout();
		expect(response.headers.get("Location")).toContain("/__fake/pay/");
	});

	it("契約の管理画面は、ブラウザが何を送っても自分の顧客 ID で開く", async () => {
		const victim = await subscribed();
		const { browser, customer } = await subscribed();
		const response = await browser.request(`/api/billing/portal?customer=${victim.customer}`, {
			method: "POST",
			headers: { Origin: ORIGIN },
			body: new URLSearchParams({ customer: victim.customer }),
		});
		expect(response.headers.get("Location")).toMatch(new RegExp(`/portal/${customer}$`));
	});

	it("別サイトから送られた支払いの操作は受け付けない", async () => {
		const { browser } = await openCheckout();
		for (const path of ["/api/billing/checkout", "/api/billing/portal", "/api/account/delete"]) {
			expect((await browser.post(path, "https://evil.example")).status).toBe(403);
		}
	});
});

describe("偽の通知", () => {
	const payload = () => notification(updated, "sub_1");

	it("署名なし、でたらめな署名、別の秘密での署名は 400", async () => {
		const body = payload();
		expect((await deliver(body, "")).status).toBe(400);
		expect((await deliver(body, `t=${nowInSeconds()},v1=${"0".repeat(64)}`)).status).toBe(400);
		const other = await signature(body, { secret: "whsec_attacker" });
		expect((await deliver(body, other)).status).toBe(400);
	});

	it("署名のあとで本文を1文字でも変えると 400", async () => {
		const body = payload();
		const header = await signature(body);
		expect((await deliver(body.replace("sub_1", "sub_2"), header)).status).toBe(400);
		expect((await deliver(`${body} `, header)).status).toBe(400);
	});

	it("本物の通知を写し取って、5分より後に送り直しても 400", async () => {
		const { subscription } = await subscribed();
		const body = notification(updated, subscription);
		const old = await signature(body, { timestamp: nowInSeconds() - 301 });
		expect((await deliver(body, old)).status).toBe(400);
		const recent = await signature(body, { timestamp: nowInSeconds() - 290 });
		expect((await deliver(body, recent)).status).toBe(200);
	});

	it("署名が正しくても、本番とテストが食い違えば 400", async () => {
		expect((await deliver(notification(updated, "sub_1", { livemode: true }))).status).toBe(400);
	});
});

describe("通知の重複・追い越し・失敗", () => {
	it("同じ通知が2回届いても、2回目は Stripe にも聞かない", async () => {
		const { subscription } = await subscribed();
		const body = notification(updated, subscription);
		await deliver(body);
		const before = (await fakeStripe("state")).requests.length;
		const again = await deliver(body);
		expect(await again.json()).toEqual({ result: "already_processed" });
		expect((await fakeStripe("state")).requests.length).toBe(before);
	});

	it("解約の通知のあとに、遅れて作成の通知が届いても、権利は戻らない", async () => {
		const { browser, session } = await openCheckout();
		const subscription = await fakeStripe("complete", { session });
		await fakeStripe("update", { id: subscription.id, values: { status: "canceled" } });
		await deliver(notification("v1.customer.subscription.deleted", subscription.id));
		await deliver(notification("v1.customer.subscription.created", subscription.id));
		expect(await paid(browser)).toBe(false);
	});

	it("2つの通知を同時に処理し、古い答えがあとから返ってきても、新しいほうが残る", async () => {
		const { browser, subscription } = await subscribed();
		await fakeStripe("set", { slowReads: [300, 0] }); // 1つ目の問い合わせだけ遅い
		const slow = deliver(notification(updated, subscription));
		await new Promise((resolve) => setTimeout(resolve, 100));
		await fakeStripe("update", { id: subscription, values: { status: "canceled" } });
		await deliver(notification("v1.customer.subscription.deleted", subscription));
		expect((await slow).status).toBe(200);
		expect(
			await rows(`SELECT status, rev FROM subscriptions WHERE id = '${subscription}'`),
		).toEqual([{ status: "canceled", rev: 2 }]);
		expect(await paid(browser)).toBe(false);
	});

	it("途中で失敗したら 500 を返して印を付けず、送り直しで権利が付く", async () => {
		const { browser, session } = await openCheckout();
		const subscription = await fakeStripe("complete", { session });
		const body = notification("v1.customer.subscription.created", subscription.id);
		await fakeStripe("set", { failWith: 500 });
		expect((await deliver(body)).status).toBe(500);
		expect(await paid(browser)).toBe(false);
		await fakeStripe("set", { failWith: 0 });
		expect((await deliver(body)).status).toBe(200);
		expect(await paid(browser)).toBe(true);
	});
});

describe("権利を外す", () => {
	const subscription = (status: string, start: number, end: number) =>
		({
			status,
			items: { data: [{ current_period_start: start, current_period_end: end }] },
		}) as Stripe.Subscription;

	it.each([
		["active", 2000 + DAY],
		["trialing", 2000 + DAY],
		["past_due", 1000 + 7 * DAY],
		["incomplete", 0],
		["incomplete_expired", 0],
		["unpaid", 0],
		["paused", 0],
		["canceled", 0],
		["これから増えるかもしれない状態", 0],
	])("状態が %s なら、使える期限は %d", (status, expected) => {
		expect(accessUntil(subscription(status, 1000, 2000))).toBe(expected);
	});

	it("通知が1つも来なくても、期限を過ぎれば使えなくなる", async () => {
		const { browser, subscription: id } = await subscribed();
		await env.DB.prepare("UPDATE subscriptions SET access_until = ? WHERE id = ?")
			.bind(nowInSeconds() - 1, id)
			.run();
		expect(await paid(browser)).toBe(false);
	});

	const refund = async (subscription: string, values = {}) => {
		const { id } = await fakeStripe("refund", { subscription, ...values });
		return deliver(notification("v1.refund.created", id));
	};

	it("全額の返金で外れ、一部の返金では外れない。分けて返しても、合計が全額なら外れる", async () => {
		const { browser, subscription: id } = await subscribed();
		await refund(id, { amount: 200 });
		expect(await paid(browser)).toBe(true);
		await refund(id, { amount: 300 });
		expect(await paid(browser)).toBe(false);

		// 契約の通知があとから来ても、返金の印は消えない
		await deliver(notification(updated, id));
		expect(await paid(browser)).toBe(false);
	});

	it("失敗した返金と取り消した返金は、合計に入れない", async () => {
		const { browser, subscription: id } = await subscribed();
		await refund(id, { status: "failed" });
		await refund(id, { status: "canceled" });
		await refund(id, { amount: 100 });
		expect(await paid(browser)).toBe(true);
	});

	it("契約と関係のない支払いの返金では、何も変えずに終える", async () => {
		const { browser } = await subscribed();
		expect((await refund("sub_none")).status).toBe(200);
		expect(await paid(browser)).toBe(true);
	});

	it("不審請求は中身を聞かずに記録し、Stripe の設定による解約の通知で外れる", async () => {
		const { browser, subscription: id } = await subscribed();
		const before = (await fakeStripe("state")).requests.length;
		expect((await deliver(notification("v1.charge.dispute.created", "dp_1"))).status).toBe(200);
		expect((await fakeStripe("state")).requests.length).toBe(before);

		await fakeStripe("update", { id, values: { status: "canceled" } });
		await deliver(notification("v1.customer.subscription.deleted", id));
		expect(await paid(browser)).toBe(false);
	});
});

describe("有料会員の問題", () => {
	it("無料なら10問で止まり、払うとその日のうちに続きを開ける", async () => {
		const { browser, session } = await openCheckout();
		const open = (id: string) => browser.open(id);
		for (const { id } of questions.slice(0, 10)) await open(id);
		expect((await open("q11")).status).toBe(403);

		const subscription = await fakeStripe("complete", { session });
		await deliver(notification("v1.customer.subscription.created", subscription.id));
		const opened = await open("q11");
		expect(opened.status).toBe(200);
		expect((await opened.json<any>()).left).toBe(null);
	});

	it("11問以上開いた日に解約しても、残りは 0 と出る", async () => {
		const { browser, subscription } = await subscribed();
		for (const { id } of questions) await browser.open(id);
		await fakeStripe("update", { id: subscription, values: { status: "canceled" } });
		await deliver(notification("v1.customer.subscription.deleted", subscription));
		const list = await (await browser.request("/api/me")).json<any>();
		expect(list.left).toBe(0);
	});

	it("進み具合は、有料会員が自分の分だけを読める", async () => {
		const { browser } = await subscribed();
		await browser.open("q01");
		await browser.answer("q01", 2);
		const mine = await (await browser.request("/api/progress")).json<any>();
		expect(mine.topics).toEqual([{ topic: "数", answered: 1, correct: 1 }]);
		expect(mine.history).toMatchObject([{ id: "q01", correct: 1 }]);
		const other = await subscribed();
		const others = await (await other.browser.request("/api/progress")).json<any>();
		expect(others).toMatchObject({ topics: [], history: [] });
	});
});

describe("1日1回の突き合わせ", () => {
	it("届かなかった通知の分を直し、件数だけを返す", async () => {
		await reconcile();
		// 払ったのに通知が届かなかった人
		const missed = await openCheckout();
		await fakeStripe("complete", { session: missed.session });
		// 解約の通知が届かなかった人
		const stale = await subscribed();
		await fakeStripe("update", { id: stale.subscription, values: { status: "canceled" } });
		// アプリの知らない顧客の契約
		const unknown = await fakeStripe("subscribe", { customer: "cus_unknown" });
		// 最初の支払いが済まないまま期限が切れた契約。請求は起きないので、数えない。
		await fakeStripe("subscribe", { customer: "cus_unknown", status: "incomplete_expired" });

		expect(await paid(missed.browser)).toBe(false);
		expect(await paid(stale.browser)).toBe(true);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const report = await reconcile();
		expect(report).toMatchObject({ fixed: 2, left: 0, unknownCustomers: 1 });
		// 人が Stripe の画面で開けるように、契約の ID だけは残す
		expect(warn).toHaveBeenCalledWith({
			event: "needs_human",
			type: "unknown_customer",
			subscription: unknown.id,
		});
		warn.mockRestore();
		expect(await paid(missed.browser)).toBe(true);
		expect(await paid(stale.browser)).toBe(false);
		expect(await reconcile()).toMatchObject({ fixed: 0, left: 0 });
	});

	it("Stripe に聞けないときは、何も書き換えずに失敗する", async () => {
		const { browser } = await subscribed();
		await fakeStripe("set", { failWith: 500 });
		await expect(reconcile()).rejects.toThrow();
		expect(await paid(browser)).toBe(true);
	});
});

describe("退会", () => {
	async function remove(browser: Browser): Promise<void> {
		const ctx = createExecutionContext();
		const cookie = [...browser.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		const request = new Request(`${ORIGIN}/api/account/delete`, {
			method: "POST",
			headers: { Origin: ORIGIN, Cookie: cookie },
		});
		const response = await worker.fetch(request as never, env, ctx);
		expect(response.status).toBe(202);
		await waitOnExecutionContext(ctx);
	}

	async function runCron(): Promise<void> {
		const ctx = createExecutionContext();
		await (worker as any).scheduled(createScheduledController(), env, ctx);
		await waitOnExecutionContext(ctx);
	}

	const countRows = async (userId: string) =>
		(
			await rows(`SELECT (SELECT count(*) FROM users WHERE id = '${userId}')
				+ (SELECT count(*) FROM customers WHERE user_id = '${userId}')
				+ (SELECT count(*) FROM subscriptions WHERE user_id = '${userId}')
				+ (SELECT count(*) FROM plays WHERE user_id = '${userId}')
				+ (SELECT count(*) FROM progress WHERE user_id = '${userId}')
				+ (SELECT count(*) FROM note_reads WHERE user_id = '${userId}') AS n`)
		)[0]?.n;

	it("解約、WorkOS の削除、D1 の削除まで進み、あとから届く通知で行が戻らない", async () => {
		const { browser, userId, subscription, customer } = await subscribed();
		// 最初の支払いが済まないまま期限が切れた契約が残っていても、そこで止まらない
		await fakeStripe("subscribe", { customer, status: "incomplete_expired" });
		await browser.open("q01");
		await browser.answer("q01", 0);
		// 進み具合の画面を開いた人には、単元ごとの合計の行もある
		expect((await browser.request("/api/progress")).status).toBe(200);
		const made = (await rows(`SELECT count(*) AS n FROM progress WHERE user_id = '${userId}'`))[0]
			?.n;
		expect(made).toBe(1);
		// 解説ノートを読んだ印
		await rows(`INSERT INTO note_reads (slug, user_id) VALUES ('sum', '${userId}')`);
		expect(await countRows(userId)).toBe(6);
		await remove(browser);
		const { subscriptions } = await fakeStripe("state");
		expect(subscriptions.find((s: any) => s.id === subscription).status).toBe("canceled");
		expect((await fake("stats")).deletedUsers).toContain(userId);
		expect(await countRows(userId)).toBe(0);

		const late = await deliver(notification("v1.customer.subscription.deleted", subscription));
		expect(late.status).toBe(200);
		expect(await countRows(userId)).toBe(0);
		// 手元に残った JWT では、もう入れない
		expect((await browser.request("/api/me")).status).toBe(403);
	});

	it.each([
		["Stripe", () => fakeStripe("set", { failWith: 500 })],
		["WorkOS", () => fake("set", { failWith: 500 })],
	])("%s が落ちていて途中で止まっても、次の定期実行が最後まで進める", async (_, breakIt) => {
		const { browser, userId } = await subscribed();
		await breakIt();
		await remove(browser);
		expect(await rows(`SELECT status FROM users WHERE id = '${userId}'`)).toEqual([
			{ status: "deleting" },
		]);
		expect((await browser.request("/api/me")).status).toBe(403);

		await fakeStripe("set", { failWith: 0 });
		await fake("set", { failWith: 0 });
		await runCron();
		expect(await countRows(userId)).toBe(0);
	});

	it("開いたままの支払い画面から、退会後に契約できない", async () => {
		const { browser, session } = await openCheckout();
		await remove(browser);
		const { sessions } = await fakeStripe("state");
		expect(sessions.find((s: any) => s.id === session).status).toBe("expired");
	});
});

it("Stripe に聞くのは決めた入口だけで、カード情報が返る入口は1度も呼ばない", async () => {
	const { subscription } = await subscribed();
	const { id } = await fakeStripe("refund", { subscription });
	await deliver(notification("v1.refund.created", id));
	await reconcile();
	const { requests } = await fakeStripe<{ requests: string[] }>("state");
	expect([...new Set(requests)].sort()).toEqual([
		"DELETE /v1/subscriptions/:id",
		"GET /v1/checkout/sessions",
		"GET /v1/invoice_payments",
		"GET /v1/invoices/:id/lines",
		"GET /v1/refunds",
		"GET /v1/refunds/:id",
		"GET /v1/subscriptions",
		"GET /v1/subscriptions/:id",
		"POST /v1/billing_portal/sessions",
		"POST /v1/checkout/sessions",
		"POST /v1/checkout/sessions/:id/expire",
		"POST /v1/customers",
	]);
	// 応答を広げる expand も使わない。広げると、番号だけの所にカードの中身が入りうる。
	expect((await fakeStripe("state")).expanded).toBe(0);
});
