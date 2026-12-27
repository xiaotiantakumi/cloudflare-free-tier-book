import { env } from "cloudflare:workers";
import { base64url } from "jose";

export type Tokens = { accessToken: string; refreshToken: string };

/** やり直しても直らない失敗。利用者にログインし直してもらう。 */
export class SessionEnded extends Error {}
/** 相手か通信の都合による一時的な失敗。ログイン状態は消さない。 */
export class WorkosUnavailable extends Error {}

export function callbackUrl(): string {
	return `${env.APP_ORIGIN}/auth/callback`;
}

export async function authorizeUrl(state: string, verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const url = new URL(`${env.WORKOS_API}/user_management/authorize`);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: env.WORKOS_CLIENT_ID,
		redirect_uri: callbackUrl(),
		provider: "authkit",
		state,
		code_challenge: base64url.encode(new Uint8Array(digest)),
		code_challenge_method: "S256",
	}).toString();
	return url.href;
}

export function exchangeCode(code: string, verifier: string): Promise<Tokens> {
	return requestTokens({ grant_type: "authorization_code", code, code_verifier: verifier });
}

export function refreshTokens(refreshToken: string): Promise<Tokens> {
	return requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });
}

async function requestTokens(params: Record<string, string>): Promise<Tokens> {
	let response: Response;
	try {
		response = await fetch(`${env.WORKOS_API}/user_management/authenticate`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				client_id: env.WORKOS_CLIENT_ID,
				client_secret: env.WORKOS_API_KEY,
				...params,
			}),
			signal: AbortSignal.timeout(5000),
		});
	} catch {
		throw new WorkosUnavailable("network");
	}
	if (response.status === 408 || response.status === 429 || response.status >= 500) {
		throw new WorkosUnavailable(`status ${response.status}`);
	}
	if (!response.ok) {
		throw new SessionEnded(`status ${response.status}`);
	}
	// 応答には氏名やメールアドレスも入っている。2つのトークンだけを取り出し、残りは捨てる。
	try {
		const body = await response.json<{ access_token: string; refresh_token: string }>();
		return { accessToken: body.access_token, refreshToken: body.refresh_token };
	} catch {
		// 応答が途中で切れた。通信の失敗と同じ扱いにする。
		throw new WorkosUnavailable("body");
	}
}

export function logoutUrl(sessionId: string): string {
	const url = new URL(`${env.WORKOS_API}/user_management/sessions/logout`);
	url.searchParams.set("session_id", sessionId);
	url.searchParams.set("return_to", `${env.APP_ORIGIN}/`);
	return url.href;
}

/** WorkOS 側の利用者を消す。すでに無ければ成功とみなす。 */
export async function deleteWorkosUser(userId: string): Promise<void> {
	const response = await fetch(
		`${env.WORKOS_API}/user_management/users/${encodeURIComponent(userId)}`,
		{
			method: "DELETE",
			headers: { Authorization: `Bearer ${env.WORKOS_API_KEY}` },
			signal: AbortSignal.timeout(5000),
		},
	);
	if (!response.ok && response.status !== 404) {
		throw new WorkosUnavailable(`delete status ${response.status}`);
	}
}
