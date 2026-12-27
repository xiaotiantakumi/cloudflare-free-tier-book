// 手元の試験で使う、Stripe の代わり。このアプリが呼ぶ入口だけを、公式の型の形に合わせて返す。
// 本物の計算（請求、日割り、再請求）はしない。本物の動きを保証するものではない。
type Options = { origin: string; key: string; price: string };
type Data = Record<string, any>;

const PRICE = 500;
const MONTH = 30 * 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);
const list = (data: Data[]) => Response.json({ object: "list", data, has_more: false });
const fail = (status: number, message: string) =>
	Response.json({ error: { type: "invalid_request_error", message } }, { status });

export function createFakeStripe(options: Options) {
	const customers = new Map<string, Data>();
	const sessions = new Map<string, Data>();
	const subscriptions = new Map<string, Data>();
	const refunds = new Map<string, Data>();
	const idempotent = new Map<string, Data>();
	const requests: string[] = [];
	const portals: Data[] = [];
	let counter = 0;
	let expanded = 0;
	let failWith = 0;
	let failRoute = ""; // 空なら全部の入口が失敗する
	let slowReads: number[] = [];

	const subscribe = (customer: string, values: Data = {}): Data => {
		const n = ++counter;
		const subscription = {
			id: `sub_${n}`,
			object: "subscription",
			customer,
			status: values.status ?? "active",
			items: {
				object: "list",
				data: [
					{
						id: `si_${n}`,
						current_period_start: values.start ?? now(),
						current_period_end: values.end ?? now() + MONTH,
					},
				],
			},
		};
		subscriptions.set(subscription.id, subscription);
		return subscription;
	};

	/** 支払い画面で払い終えたことにする。 */
	const complete = (id: string): Data => {
		const session = sessions.get(id);
		if (session?.status !== "open") throw new Error("session is not open");
		session.status = "complete";
		session.url = null;
		// 本物では、支払い画面で入れた氏名とメールアドレスがここに入る。
		session.customer_details = { email: "payer@example.com", name: "支払 花子" };
		const subscription = subscribe(session.customer);
		session.subscription = subscription.id;
		return subscription;
	};

	async function control(action: string, request: Request): Promise<Response> {
		const body: Data = request.method === "POST" ? await request.json() : {};
		switch (action) {
			case "subscribe":
				return Response.json(subscribe(body.customer, body));
			case "complete":
				return Response.json(complete(body.session));
			case "update": {
				const target = [sessions, subscriptions, refunds]
					.map((store) => store.get(body.id))
					.find(Boolean);
				Object.assign(target ?? {}, body.values);
				return Response.json(target ?? null);
			}
			case "refund": {
				// 番号 n の契約の、最初の支払い（500円）を返金したことにする。
				const n = body.subscription.replace("sub_", "");
				const refund = {
					id: `re_${++counter}`,
					object: "refund",
					amount: body.amount ?? PRICE,
					payment_intent: `pi_${n}`,
					status: body.status ?? "succeeded",
				};
				refunds.set(refund.id, refund);
				return Response.json(refund);
			}
			case "set":
				failWith = body.failWith ?? failWith;
				failRoute = body.failRoute ?? "";
				slowReads = body.slowReads ?? slowReads;
				return Response.json({ ok: true });
			default:
				return Response.json({
					requests,
					expanded,
					portals,
					customers: customers.size,
					sessions: [...sessions.values()],
					subscriptions: [...subscriptions.values()],
				});
		}
	}

	async function create(request: Request, build: (form: URLSearchParams) => Data) {
		const key = request.headers.get("Idempotency-Key");
		const saved = key && idempotent.get(key);
		if (saved) return Response.json(saved);
		const made = build(new URLSearchParams(await request.text()));
		if (key) idempotent.set(key, made);
		return Response.json(made);
	}

	return async function handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const { pathname, searchParams: query } = url;
		if (pathname.startsWith("/__fake/")) return control(pathname.slice(8), request);
		const route = `${request.method} ${pathname.replace(/\/(cus|cs|sub|re|in)_\w+/, "/:id")}`;
		requests.push(route);
		if (url.search.includes("expand")) expanded++;
		if (request.headers.get("Authorization") !== `Bearer ${options.key}`)
			return fail(401, "bad key");
		if (failWith && (!failRoute || failRoute === route)) return fail(failWith, "fake outage");
		const id = pathname.match(/\/((?:cus|cs|sub|re|in)_\w+)/)?.[1] ?? "";

		switch (route) {
			case "POST /v1/customers":
				return create(request, (form) => {
					const customer = {
						id: `cus_${++counter}`,
						object: "customer",
						email: null,
						metadata: { app_user_id: form.get("metadata[app_user_id]") },
					};
					customers.set(customer.id, customer);
					return customer;
				});
			case "GET /v1/checkout/sessions":
				return list(
					[...sessions.values()]
						.reverse()
						.filter(
							(s) =>
								s.customer === query.get("customer") &&
								(!query.has("status") || s.status === query.get("status")),
						),
				);
			case "POST /v1/checkout/sessions":
				return create(request, (form) => {
					if (form.get("line_items[0][price]") !== options.price) throw new Error("unknown price");
					const sessionId = `cs_${++counter}`;
					const session = {
						id: sessionId,
						object: "checkout.session",
						customer: form.get("customer"),
						client_reference_id: form.get("client_reference_id"),
						success_url: form.get("success_url"),
						status: "open",
						url: `${options.origin}/__fake/pay/${sessionId}`,
					};
					sessions.set(sessionId, session);
					return session;
				});
			case "POST /v1/checkout/sessions/:id/expire":
				Object.assign(sessions.get(id)!, { status: "expired", url: null });
				return Response.json(sessions.get(id));
			case "POST /v1/billing_portal/sessions":
				return create(request, (form) => {
					const portal = {
						object: "billing_portal.session",
						return_url: form.get("return_url"),
						url: `${options.origin}/portal/${form.get("customer")}`,
					};
					portals.push(portal);
					return portal;
				});
			case "GET /v1/subscriptions":
				return list(
					[...subscriptions.values()].filter(
						(s) =>
							s.status !== "canceled" &&
							(!query.has("customer") || s.customer === query.get("customer")),
					),
				);
			case "GET /v1/subscriptions/:id": {
				// 読んだ時点の内容を、わざと遅らせて返す。通知の追い越しを作るのに使う。
				const body = JSON.stringify(subscriptions.get(id));
				const delay = slowReads.shift() ?? 0;
				await new Promise((resolve) => setTimeout(resolve, delay));
				return new Response(body, { headers: { "Content-Type": "application/json" } });
			}
			case "DELETE /v1/subscriptions/:id": {
				const target = subscriptions.get(id)!;
				// 終わった契約の解約を断られても困らないかを見るため、ここでは断る。
				if (["canceled", "incomplete_expired"].includes(target.status))
					return fail(404, "already ended");
				return Response.json(Object.assign(target, { status: "canceled" }));
			}
			// 請求書と支払いの番号は、契約の番号にそろえてある（sub_3 なら in_3 と pi_3）。
			case "GET /v1/refunds/:id":
				return Response.json(refunds.get(id));
			case "GET /v1/refunds":
				return list(
					[...refunds.values()].filter((r) => r.payment_intent === query.get("payment_intent")),
				);
			case "GET /v1/invoice_payments": {
				const n = query.get("payment[payment_intent]")?.replace("pi_", "");
				if (!subscriptions.has(`sub_${n}`)) return list([]);
				return list([{ object: "invoice_payment", invoice: `in_${n}`, amount_paid: PRICE }]);
			}
			case "GET /v1/invoices/:id/lines": {
				const subscription = id.replace("in_", "sub_");
				const parent = { subscription_item_details: { subscription } };
				return list([{ object: "line_item", amount: PRICE, parent }]);
			}
			default:
				return fail(404, `fake has no ${route}`);
		}
	};
}
