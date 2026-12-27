// 偽の WorkOS、Stripe、Turnstile、Workers AI を手元で動かす。cf dev --mode fake と組で使う。
import { createServer } from "node:http";
import Stripe from "stripe";
import { createFakeAi } from "./ai.ts";
import { createFakeStripe } from "./stripe.ts";
import { createFakeTurnstile } from "./turnstile.ts";
import { createFakeWorkos } from "./workos.ts";

const APP = "http://localhost:5173";
const WORKOS = "http://localhost:8799";
const STRIPE = "http://localhost:8798";
const TURNSTILE = "http://localhost:8797";

type Handler = (request: Request) => Promise<Response>;

function serve(origin: string, handle: Handler): void {
	createServer(async (incoming, outgoing) => {
		const chunks: Buffer[] = [];
		for await (const chunk of incoming) chunks.push(chunk);
		const response = await handle(
			new Request(origin + incoming.url, {
				method: incoming.method,
				headers: incoming.headers as Record<string, string>,
				body: chunks.length ? Buffer.concat(chunks) : undefined,
			}),
		);
		outgoing.writeHead(response.status, Object.fromEntries(response.headers));
		outgoing.end(Buffer.from(await response.arrayBuffer()));
	}).listen(Number(new URL(origin).port), "127.0.0.1", () => console.log(`fake: ${origin}`));
}

const fakeStripe = createFakeStripe({
	origin: STRIPE,
	key: "sk_test_fake",
	price: "price_fake_500",
});

/** 署名を付けて、手元のアプリへ通知を送る。 */
async function notify(type: string, objectId: string): Promise<void> {
	const payload = JSON.stringify({
		id: `evt_test_${crypto.randomUUID().replaceAll("-", "")}`,
		object: "v2.core.event",
		type,
		livemode: false,
		created: new Date().toISOString(),
		context: null,
		related_object: { id: objectId, type: "subscription", url: `/v1/subscriptions/${objectId}` },
	});
	const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_fake" });
	const response = await fetch(`${APP}/api/stripe/webhook`, {
		method: "POST",
		headers: { "Stripe-Signature": header },
		body: payload,
	});
	console.log(`${type} ${objectId} -> ${response.status} ${await response.text()}`);
}

async function call(action: string, body: unknown): Promise<any> {
	const request = new Request(`${STRIPE}/__fake/${action}`, {
		method: "POST",
		body: JSON.stringify(body),
	});
	return (await fakeStripe(request)).json();
}

serve(
	WORKOS,
	await createFakeWorkos({
		origin: WORKOS,
		clientId: "client_fake_drill",
		apiKey: "fake_api_key",
		redirectUri: `${APP}/auth/callback`,
	}),
);

serve(
	TURNSTILE,
	createFakeTurnstile({
		origin: TURNSTILE,
		secret: "turnstile_fake",
		hostname: new URL(APP).hostname,
	}),
);

serve("http://localhost:8796", createFakeAi());

serve(STRIPE, async (request) => {
	const { pathname } = new URL(request.url);
	// 支払い画面の代わり。開くと支払い済みになり、2秒おくれて通知が届く。
	const session = pathname.match(/^\/__fake\/pay\/(\w+)$/)?.[1];
	if (session) {
		const subscription = await call("complete", { session });
		setTimeout(() => void notify("v1.customer.subscription.created", subscription.id), 2000);
		return Response.redirect(`${APP}/billing.html`, 303);
	}
	// 例: curl -X POST localhost:8798/__fake/cancel/sub_3
	const canceled = pathname.match(/^\/__fake\/cancel\/(\w+)$/)?.[1];
	if (canceled) {
		await call("update", { id: canceled, values: { status: "canceled" } });
		await notify("v1.customer.subscription.deleted", canceled);
		return Response.json({ canceled });
	}
	return fakeStripe(request);
});
