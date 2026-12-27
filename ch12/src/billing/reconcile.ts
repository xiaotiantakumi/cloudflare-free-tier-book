import { env } from "cloudflare:workers";
import type Stripe from "stripe";
import { accessUntil } from "./access.ts";
import { idOf, stripe } from "./stripe.ts";
import { syncSubscription } from "./sync.ts";

/** 1回の実行で直す件数の上限。無料プランは外への通信が1回の実行で50回までなので控えめにする。 */
const MAX_FIXES = 20;
const MAX_PAGES = 10;
const KEEP_EVENTS = 40 * 24 * 60 * 60;

type Row = { id: string; status: string; access_until: number; refunded: number };

export type Report = {
	live: number;
	fixed: number;
	left: number;
	unknownCustomers: number;
	refundedButBilling: number;
};

/** 終わっていない契約を Stripe から全部読む。解約が済んだものは返ってこないが、期限切れは返ってくる。 */
async function liveSubscriptions(): Promise<Map<string, Stripe.Subscription>> {
	const found = new Map<string, Stripe.Subscription>();
	let after: string | undefined;
	for (let page = 0; page < MAX_PAGES; page++) {
		const list = await stripe.subscriptions.list({
			limit: 100,
			...(after && { starting_after: after }),
		});
		for (const subscription of list.data) {
			if (subscription.status !== "incomplete_expired") found.set(subscription.id, subscription);
		}
		after = list.data.at(-1)?.id;
		if (!list.has_more) return found;
	}
	// 途中までの一覧で「Stripe に無い」と決めつけると、払っている人の権利を外してしまう。
	throw new Error("too_many_subscriptions");
}

/** 自動では直さず、人が Stripe の画面で見る契約。開けるように、契約の ID だけを残す。 */
function askHuman(type: string, subscription: string): void {
	console.warn({ event: "needs_human", type, subscription });
}

export async function reconcile(): Promise<Report> {
	const live = await liveSubscriptions();
	const now = Math.floor(Date.now() / 1000);
	const [rows, customers] = await env.DB.batch<Row & { customer_id: string }>([
		env.DB.prepare("SELECT id, status, access_until, refunded FROM subscriptions"),
		env.DB.prepare("SELECT customer_id FROM customers"),
	]);
	const known = new Map((rows?.results ?? []).map((row) => [row.id, row]));
	const owners = new Set((customers?.results ?? []).map((row) => row.customer_id));

	const wrong: string[] = [];
	let unknownCustomers = 0;
	let refundedButBilling = 0;
	for (const [id, subscription] of live) {
		const row = known.get(id);
		if (!owners.has(idOf(subscription.customer) ?? "")) {
			unknownCustomers++;
			askHuman("unknown_customer", id);
		} else if (
			row?.status !== subscription.status ||
			row.access_until !== accessUntil(subscription)
		) {
			wrong.push(id);
		}
		if (row?.refunded) {
			refundedButBilling++;
			askHuman("refunded_but_billing", id);
		}
	}
	for (const row of known.values()) {
		if (row.access_until > now && !live.has(row.id)) wrong.push(row.id);
	}

	for (const id of wrong.slice(0, MAX_FIXES)) await syncSubscription(id);
	await env.DB.prepare("DELETE FROM stripe_events WHERE processed_at < ?")
		.bind(now - KEEP_EVENTS)
		.run();

	// 出すのは件数だけ。運営者が毎日ログで見る。
	const fixed = Math.min(wrong.length, MAX_FIXES);
	return {
		live: live.size,
		fixed,
		left: wrong.length - fixed,
		unknownCustomers,
		refundedButBilling,
	};
}
