import { env } from "cloudflare:workers";
import { accessUntil } from "./access.ts";
import { idOf, stripe } from "./stripe.ts";

export type Notice = { id: string; type: string };
type SyncResult = "synced" | "unknown_customer";

const nowInSeconds = () => Math.floor(Date.now() / 1000);

function markProcessed({ id, type }: Notice, condition = "TRUE"): D1PreparedStatement {
	return env.DB.prepare(
		`INSERT INTO stripe_events (id, type, processed_at)
		 SELECT ?, ?, ? WHERE ${condition} ON CONFLICT (id) DO NOTHING`,
	).bind(id, type, nowInSeconds());
}

export async function recordEvent(notice: Notice): Promise<void> {
	await markProcessed(notice).run();
}

/** Stripe に今の契約を聞き、D1 の行をそれに合わせる。通知の処理済みの印も同時に付ける。 */
export async function syncSubscription(id: string, notice?: Notice): Promise<SyncResult> {
	for (let attempt = 0; attempt < 3; attempt++) {
		// 聞く前の版番号を控える。書くときに変わっていたら、聞き直す。
		const row = await env.DB.prepare("SELECT rev FROM subscriptions WHERE id = ?")
			.bind(id)
			.first<{ rev: number }>();
		const subscription = await stripe.subscriptions.retrieve(id);
		const owner = await env.DB.prepare("SELECT user_id FROM customers WHERE customer_id = ?")
			.bind(idOf(subscription.customer))
			.first<{ user_id: string }>();
		if (!owner) {
			// 退会して行を消した人など。行を作り直さず、印だけ付けて終える。
			if (notice) await recordEvent(notice);
			return "unknown_customer";
		}

		const statements = [
			env.DB.prepare(
				`INSERT INTO subscriptions (id, user_id, status, access_until, synced_at)
				 VALUES (?1, ?2, ?3, ?4, ?5)
				 ON CONFLICT (id) DO UPDATE
				 SET status = ?3, access_until = ?4, synced_at = ?5, rev = rev + 1
				 WHERE rev = ?6`,
			).bind(
				id,
				owner.user_id,
				subscription.status,
				accessUntil(subscription),
				nowInSeconds(),
				row?.rev ?? -1,
			),
		];
		// 直前の書き込みで行が変わったときだけ、処理済みの印を付ける。
		if (notice) statements.push(markProcessed(notice, "changes() > 0"));
		const [written] = await env.DB.batch(statements);
		if (written?.meta.changes) return "synced";
	}
	throw new Error("subscription_busy");
}

/** 全額を返金した契約の権利を止める。返金の印は、あとから来る契約の通知では消えない。 */
export async function markRefunded(id: string, notice: Notice): Promise<void> {
	if ((await syncSubscription(id)) === "unknown_customer") return recordEvent(notice);
	await env.DB.batch([
		env.DB.prepare("UPDATE subscriptions SET refunded = 1 WHERE id = ?").bind(id),
		markProcessed(notice),
	]);
}
