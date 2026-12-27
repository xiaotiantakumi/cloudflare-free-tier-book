import { env } from "cloudflare:workers";
import type Stripe from "stripe";
import { base64url } from "jose";
import { json, readBody, redirect } from "../http.ts";
import { requireHuman } from "../human.ts";
import { hasPaidAccess, requireMember } from "../users.ts";
import { idOf, stripe } from "./stripe.ts";
import { syncSubscription } from "./sync.ts";

async function findCustomer(userId: string): Promise<string | undefined> {
	const row = await env.DB.prepare("SELECT customer_id FROM customers WHERE user_id = ?")
		.bind(userId)
		.first<{ customer_id: string }>();
	return row?.customer_id;
}

/** Stripe の顧客を1人につき1つだけ作り、支払い画面へ送る前に D1 で結び付ける。 */
async function ensureCustomer(userId: string): Promise<string> {
	const existing = await findCustomer(userId);
	if (existing) return existing;
	// 同時に2回押されても、同じ合言葉（冪等キー）なら Stripe は顧客を1つしか作らない。
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId));
	const customer = await stripe.customers.create(
		{ metadata: { app_user_id: userId } },
		{ idempotencyKey: `customer-${base64url.encode(new Uint8Array(digest))}` },
	);
	await env.DB.prepare(
		"INSERT INTO customers (user_id, customer_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
	)
		.bind(userId, customer.id, Math.floor(Date.now() / 1000))
		.run();
	return customer.id;
}

/** 最後の支払い画面が払い終わっていれば、契約を取りに行く。通知が届くのを待たない。 */
async function syncFinished(latest: Stripe.Checkout.Session | undefined): Promise<void> {
	const finished = latest?.status === "complete" ? idOf(latest.subscription) : undefined;
	if (finished) await syncSubscription(finished);
}

/** 支払い画面から戻ったときに1回だけ呼ぶ。権利が付いたかを返す。 */
export async function refresh(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	if (member.paid) return json({ paid: true }, 200, member.cookies);
	const customer = await findCustomer(member.userId);
	if (!customer) return json({ paid: false }, 200, member.cookies);
	const { data } = await stripe.checkout.sessions.list({ customer, limit: 1 });
	await syncFinished(data[0]);
	return json({ paid: await hasPaidAccess(member.userId) }, 200, member.cookies);
}

/** 終わった契約と、最初の支払いが済んでいない契約。これ以外は、まだ請求が続きうる。 */
const NOT_LIVE = new Set(["canceled", "incomplete", "incomplete_expired"]);

/** Stripe に、終わっていない契約があるかを聞く。 */
async function hasLiveSubscription(customer: string): Promise<boolean> {
	const { data } = await stripe.subscriptions.list({ customer, limit: 100 });
	return data.some(({ status }) => !NOT_LIVE.has(status));
}

/** 契約の管理画面（カードの変更と解約）へ送る。 */
async function openPortal(customer: string, cookies: string[], back = "/"): Promise<Response> {
	const session = await stripe.billingPortal.sessions.create({
		customer,
		return_url: `${env.APP_ORIGIN}${back}`,
	});
	return redirect(session.url, cookies);
}

export async function checkout(request: Request): Promise<Response> {
	const form = new URLSearchParams(await readBody(request, 4096));
	const blocked = await requireHuman(form.get("cf-turnstile-response"), "checkout");
	if (blocked) return blocked;
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	if (member.paid) return json({ error: "already_subscribed" }, 409, member.cookies);

	const customer = await ensureCustomer(member.userId);
	// 開いたままの支払い画面があれば、それに戻す。2つ作ると2重に契約できてしまう。
	const { data } = await stripe.checkout.sessions.list({ customer, limit: 1 });
	const latest = data[0];
	// 払い終えたのに通知がまだ届いていない人には、契約を取りに行ってから答える。
	await syncFinished(latest);
	if (latest?.status === "complete" && (await hasPaidAccess(member.userId))) {
		return json({ error: "already_subscribed" }, 409, member.cookies);
	}
	// 有料の権利が切れていても、契約が残っていれば新しく作らない。カードを直す画面へ送る。
	if (await hasLiveSubscription(customer))
		return openPortal(customer, member.cookies, "/billing.html");
	const session =
		latest?.status === "open"
			? latest
			: await stripe.checkout.sessions.create(
					{
						mode: "subscription",
						customer,
						client_reference_id: member.userId,
						// 価格はサーバーの設定から取る。ブラウザから受け取らない。
						line_items: [{ price: env.STRIPE_PRICE, quantity: 1 }],
						success_url: `${env.APP_ORIGIN}/billing.html`,
						cancel_url: `${env.APP_ORIGIN}/`,
						locale: "ja",
					},
					// 同時に押されると、どちらも同じ「前回の画面」を見ている。だから合言葉もそろう。
					{ idempotencyKey: `checkout-${customer}-${latest?.id ?? "first"}` },
				);
	if (!session.url) throw new Error("checkout_without_url");
	return redirect(session.url, member.cookies);
}

export async function portal(request: Request): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	// 顧客 ID は必ず D1 から取る。ブラウザが送ってきた ID を使うと、他人の契約を開けてしまう。
	const customer = await findCustomer(member.userId);
	if (!customer) return json({ error: "no_billing" }, 404, member.cookies);
	return openPortal(customer, member.cookies);
}
