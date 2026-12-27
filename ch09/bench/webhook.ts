// 通知の署名の検証に、CPU を1回あたり何ミリ秒使うかを Node.js で測る。
import Stripe from "stripe";

const stripe = new Stripe("sk_test_fake");
const secret = "whsec_fake";
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const payload = JSON.stringify({
	id: "evt_test_1",
	object: "v2.core.event",
	type: "v1.customer.subscription.updated",
	livemode: false,
	created: new Date().toISOString(),
	related_object: { id: "sub_1", type: "subscription", url: "/v1/subscriptions/sub_1" },
});
const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });

async function measure(name: string, times: number) {
	const before = process.cpuUsage();
	for (let i = 0; i < times; i++) {
		await stripe.parseEventNotificationAsync(payload, header, secret, undefined, cryptoProvider);
	}
	const { user, system } = process.cpuUsage(before);
	console.log(`${name}: ${((user + system) / 1000 / times).toFixed(3)} ms/回（${times}回の平均）`);
}

await measure("署名の検証（最初の1回）", 1);
await measure("署名の検証", 5000);
