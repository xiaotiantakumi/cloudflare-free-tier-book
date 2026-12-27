import { env } from "cloudflare:workers";
import Stripe from "stripe";

const api = new URL(env.STRIPE_API);

export const stripe = new Stripe(env.STRIPE_KEY, {
	host: api.hostname,
	port: api.port || (api.protocol === "https:" ? 443 : 80),
	protocol: api.protocol === "https:" ? "https" : "http",
	httpClient: Stripe.createFetchHttpClient(),
	maxNetworkRetries: 1,
	timeout: 8000,
});

/** 使っている鍵が本番用か。テスト環境の通知で本番の権利を動かさないために使う。 */
export const isLiveKey = /^[sr]k_live_/.test(env.STRIPE_KEY);

/** 展開済みのオブジェクトでも ID だけでも、ID を取り出す。 */
export function idOf(value: string | { id: string } | null | undefined): string | undefined {
	return typeof value === "string" ? value : value?.id;
}
