import { env, exports } from "cloudflare:workers";
import Stripe from "stripe";

export const ORIGIN = "https://drill.test";

/** Cookie を覚えて自分では転送先を追わない、小さなブラウザの代わり。 */
export class Browser {
	cookies = new Map<string, string>();
	setCookieHeaders: string[] = [];

	async request(url: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		const target = new URL(url, ORIGIN);
		if (target.origin !== ORIGIN) {
			return fetch(target, { ...init, redirect: "manual" });
		}
		headers.set("Cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
		const response = await exports.default.fetch(
			new Request(target, { ...init, headers, redirect: "manual" }),
		);
		this.setCookieHeaders = response.headers.getSetCookie();
		for (const line of this.setCookieHeaders) {
			const [, name = "", value = ""] = line.match(/^([^=]+)=([^;]*)/) ?? [];
			if (line.includes("Max-Age=0")) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
		return response;
	}

	post(url: string, origin = ORIGIN): Promise<Response> {
		return this.request(url, { method: "POST", headers: { Origin: origin } });
	}

	/** 画面の操作と同じ形で、JSON を付けた POST を送る。 */
	send(url: string, body: unknown): Promise<Response> {
		return this.request(url, {
			method: "POST",
			headers: { Origin: ORIGIN },
			body: typeof body === "string" ? body : JSON.stringify(body),
		});
	}

	/** 問題を1つだけ開く。画面からは、まとめて開く。 */
	open(...ids: string[]): Promise<Response> {
		return this.send("/api/questions/open", { ids });
	}

	/** 1問だけ答える。 */
	answer(id: string, choice: unknown): Promise<Response> {
		return this.send("/api/questions/answer", { answers: { [id]: choice } });
	}

	/** 画面の Turnstile を通って、支払いのボタンを押す。 */
	async checkout(token?: string): Promise<Response> {
		return this.request("/api/billing/checkout", {
			method: "POST",
			headers: { Origin: ORIGIN },
			body: new URLSearchParams({ "cf-turnstile-response": token ?? (await humanToken()) }),
		});
	}

	/** ログインの開始から、アプリに戻って Cookie を受け取るまで。 */
	async login(returnTo = "/"): Promise<Response> {
		const start = await this.request(`/auth/login?return_to=${encodeURIComponent(returnTo)}`);
		const back = await this.request(start.headers.get("Location")!);
		return this.request(back.headers.get("Location")!);
	}
}

export async function fake<T = any>(action: string, body?: unknown): Promise<T> {
	const response = await fetch(`${env.WORKOS_API}/__fake/${action}`, {
		...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
	});
	return response.json<T>();
}

export async function fakeTurnstile<T = any>(action: string, body?: unknown): Promise<T> {
	const response = await fetch(`${env.TURNSTILE_API}/__fake/${action}`, {
		...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
	});
	return response.json<T>();
}

export async function fakeAi<T = any>(action: string, body?: unknown): Promise<T> {
	const response = await fetch(`${env.AI_FAKE}/__fake/${action}`, {
		...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
	});
	return response.json<T>();
}

/** 人が画面を開いて確認を終えたときの印を作る。 */
export async function humanToken(values = {}): Promise<string> {
	return (await fakeTurnstile("issue", values)).token;
}

export async function signed(claims = {}, seconds?: number): Promise<string> {
	const base = { sub: "user_A", sid: "session_x" };
	return (await fake("sign", { claims: { ...base, ...claims }, seconds })).token;
}

export async function addUser(id: string, status = "active"): Promise<void> {
	await env.DB.prepare(
		"INSERT INTO users (id, status, created_at) VALUES (?1, ?2, 0) ON CONFLICT (id) DO UPDATE SET status = ?2",
	)
		.bind(id, status)
		.run();
}

export async function fakeStripe<T = any>(action: string, body?: unknown): Promise<T> {
	const response = await fetch(`${env.STRIPE_API}/__fake/${action}`, {
		...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
	});
	return response.json<T>();
}

let eventCounter = 0;

/** Stripe が送ってくる通知（thin）の本文を作る。 */
export function notification(type: string, objectId: string, overrides = {}): string {
	return JSON.stringify({
		id: `evt_test_${++eventCounter}_${crypto.randomUUID().slice(0, 8)}`,
		object: "v2.core.event",
		type,
		livemode: false,
		created: new Date().toISOString(),
		context: null,
		related_object: { id: objectId, type: "fake", url: "/fake" },
		...overrides,
	});
}

export function signature(payload: string, options = {}): Promise<string> {
	return Stripe.webhooks.generateTestHeaderStringAsync({
		payload,
		secret: env.STRIPE_WEBHOOK_SECRET,
		...options,
	});
}

export async function deliver(payload: string, header?: string): Promise<Response> {
	return exports.default.fetch(
		new Request(`${ORIGIN}/api/stripe/webhook`, {
			method: "POST",
			headers: { "Stripe-Signature": header ?? (await signature(payload)) },
			body: payload,
		}),
	);
}
