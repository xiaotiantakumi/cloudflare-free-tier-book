import type Stripe from "stripe";

const DAY = 24 * 60 * 60;
/** 更新の支払いと通知が少し遅れても、払っている人を締め出さないための余裕。 */
const RENEWAL_MARGIN = 1 * DAY;
/** 更新の支払いに失敗した人が、カードを直すまで待つ期間。 */
const PAST_DUE_GRACE = 7 * DAY;

/** この契約で、いつ（秒）まで有料の機能を使わせるか。0 なら使わせない。 */
export function accessUntil(subscription: Stripe.Subscription): number {
	const items = subscription.items.data;
	switch (subscription.status) {
		case "active":
		case "trialing":
			return Math.max(...items.map((item) => item.current_period_end)) + RENEWAL_MARGIN;
		case "past_due":
			// 期間は次の月に進んでいるので、終わりではなく始まりから数える。
			return Math.max(...items.map((item) => item.current_period_start)) + PAST_DUE_GRACE;
		default:
			return 0;
	}
}
