import { env } from "cloudflare:workers";
import type Stripe from "stripe";
import { json, readBody } from "../http.ts";
import { idOf, isLiveKey, stripe } from "./stripe.ts";
import { markRefunded, type Notice, recordEvent, syncSubscription } from "./sync.ts";

/** 中身のない形（thin）の通知は小さい。大きな本文は、署名の計算をする前に断る。 */
const MAX_BODY = 64 * 1024;

export async function webhook(request: Request): Promise<Response> {
	// 署名は届いたままの本文に対して付いている。JSON に直す前の文字列を渡す。
	const body = await readBody(request, MAX_BODY);
	if (body === undefined) return json({ error: "too_large" }, 413);
	const signature = request.headers.get("Stripe-Signature") ?? "";
	let event: Stripe.V2.Core.EventNotification;
	try {
		event = await stripe.parseEventNotificationAsync(body, signature, env.STRIPE_WEBHOOK_SECRET);
	} catch {
		console.warn({ event: "webhook_rejected", reason: "bad_signature" });
		return json({ error: "bad_signature" }, 400);
	}
	if (event.livemode !== isLiveKey) {
		console.warn({ event: "webhook_rejected", reason: "wrong_mode" });
		return json({ error: "wrong_mode" }, 400);
	}

	const seen = await env.DB.prepare("SELECT 1 FROM stripe_events WHERE id = ?")
		.bind(event.id)
		.first();
	if (seen) return json({ result: "already_processed" });

	try {
		await handle(event);
		return json({ result: "ok" });
	} catch (error) {
		// 成功を返さなければ、Stripe が時間をおいて送り直す。
		console.error({ event: "webhook_failed", type: event.type, message: String(error) });
		return json({ error: "retry_later" }, 500);
	}
}

async function handle(event: Stripe.V2.Core.EventNotification): Promise<void> {
	const notice: Notice = { id: event.id, type: event.type };
	switch (event.type) {
		case "v1.customer.subscription.created":
		case "v1.customer.subscription.updated":
		case "v1.customer.subscription.deleted":
			await syncSubscription(event.related_object.id, notice);
			return;
		case "v1.refund.created":
			return applyRefund(event.related_object.id, notice);
		case "v1.charge.dispute.created":
		case "v1.refund.failed":
			// お金の判断は人がする。種類だけを残し、中身は Stripe の画面で見る。
			console.warn({ event: "needs_human", type: event.type });
			return recordEvent(notice);
		default:
			// 頼んでいない種類の通知。設定の間違いに気づけるよう、ログには残す。
			console.warn({ event: "webhook_unhandled", type: event.type });
	}
}

/**
 * 支払いの全額が返っていれば、もとの契約の権利を止める。
 * 決済の記録（Charge）にはカードの下4桁や有効期限が入っているので、読みに行かない。
 */
async function applyRefund(refundId: string, notice: Notice): Promise<void> {
	const refund = await stripe.refunds.retrieve(refundId);
	const intent = idOf(refund.payment_intent);
	if (!intent) return noSubscription(notice);
	const payments = await stripe.invoicePayments.list({
		payment: { type: "payment_intent", payment_intent: intent },
	});
	const [payment] = payments.data;
	const invoice = idOf(payment?.invoice);
	if (!payment?.amount_paid || !invoice) return noSubscription(notice);

	// 何回かに分けて返すこともあるので、合計で比べる。一部だけの返金では権利を外さない。
	const refunds = await stripe.refunds.list({ payment_intent: intent, limit: 100 });
	const returned = refunds.data
		.filter(({ status }) => status !== "failed" && status !== "canceled")
		.reduce((sum, { amount }) => sum + amount, 0);
	if (returned < payment.amount_paid) return recordEvent(notice);

	// 請求書の本体には氏名とメールアドレスが入っているので、明細だけを読む。
	const lines = await stripe.invoices.listLineItems(invoice, { limit: 100 });
	const subscription = lines.data
		.map(({ parent }) => parent?.subscription_item_details?.subscription)
		.find(Boolean);
	return subscription ? markRefunded(subscription, notice) : noSubscription(notice);
}

function noSubscription(notice: Notice): Promise<void> {
	console.warn({ event: "refund_without_subscription" });
	return recordEvent(notice);
}
