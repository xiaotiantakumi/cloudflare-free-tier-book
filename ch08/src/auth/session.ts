import { env } from "cloudflare:workers";
import {
	ACCESS_COOKIE,
	clearCookie,
	hintCookie,
	readCookie,
	REFRESH_COOKIE,
	setCookie,
} from "./cookies.ts";
import { seal, unseal } from "./seal.ts";
import { type AccessToken, VerifyError, verifyAccessToken } from "./verify.ts";
import { refreshTokens, SessionEnded, type Tokens, WorkosUnavailable } from "./workos.ts";

const COOKIE_LIFETIME = 60 * 60 * 24 * 30;

export type AuthResult =
	| { kind: "ok"; token: AccessToken; cookies: string[] }
	| { kind: "signed_out"; cookies: string[] }
	| { kind: "unavailable"; cookies: string[] };

export async function sessionCookies(tokens: Tokens): Promise<string[]> {
	const sealed = await seal(tokens.refreshToken, REFRESH_COOKIE, env.COOKIE_KEY);
	return [
		setCookie(ACCESS_COOKIE, tokens.accessToken, COOKIE_LIFETIME),
		setCookie(REFRESH_COOKIE, sealed, COOKIE_LIFETIME),
		hintCookie(COOKIE_LIFETIME),
	];
}

export function clearedSession(): string[] {
	return [clearCookie(ACCESS_COOKIE), clearCookie(REFRESH_COOKIE), hintCookie(0)];
}

export async function authenticate(request: Request): Promise<AuthResult> {
	const access = readCookie(request, ACCESS_COOKIE);
	const refresh = readCookie(request, REFRESH_COOKIE);
	if (!access && !refresh) {
		return { kind: "signed_out", cookies: [] };
	}
	if (access) {
		try {
			return { kind: "ok", token: await verifyAccessToken(access), cookies: [] };
		} catch (error) {
			const reason = error instanceof VerifyError ? error.reason : "malformed";
			// 残すのは理由の名前だけ。トークンの中身は出さない。
			console.log({ event: "auth_failed", reason });
			if (reason === "keys_unavailable") {
				return { kind: "unavailable", cookies: [] };
			}
			// 更新で直る見込みがあるのは、期限切れと、鍵の入れ替えの直後だけ。
			if (reason !== "expired" && reason !== "unknown_key") {
				return { kind: "signed_out", cookies: clearedSession() };
			}
		}
	}
	return renew(refresh);
}

async function renew(sealed: string | undefined): Promise<AuthResult> {
	const refreshToken = sealed && (await unseal(sealed, REFRESH_COOKIE, env.COOKIE_KEY));
	if (!refreshToken) {
		return { kind: "signed_out", cookies: clearedSession() };
	}
	let cookies: string[] = [];
	try {
		const tokens = await refreshTokens(refreshToken);
		// 検証を待つ間も、新しい更新用トークンをなくさない。
		cookies = await sessionCookies(tokens);
		// 受け取ったばかりのトークンも、同じ検証を通してから使う。
		const token = await verifyAccessToken(tokens.accessToken);
		return { kind: "ok", token, cookies };
	} catch (error) {
		if (error instanceof WorkosUnavailable) {
			console.warn({ event: "refresh_unavailable", detail: error.message });
			return { kind: "unavailable", cookies };
		}
		// 新しい JWT の鍵が、まだ手元にないだけかもしれない。Cookie は消さない。
		if (
			error instanceof VerifyError &&
			(error.reason === "unknown_key" || error.reason === "keys_unavailable")
		) {
			console.warn({ event: "refresh_unavailable", detail: error.reason });
			return { kind: "unavailable", cookies };
		}
		const reason = error instanceof SessionEnded ? "session_ended" : "refresh_rejected";
		console.log({ event: "auth_failed", reason });
		return { kind: "signed_out", cookies: clearedSession() };
	}
}
