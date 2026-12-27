import { env } from "cloudflare:workers";
import { base64url } from "jose";
import { redirect } from "../http.ts";
import { ACCESS_COOKIE, clearCookie, LOGIN_COOKIE, readCookie, setCookie } from "./cookies.ts";
import { seal, unseal } from "./seal.ts";
import { clearedSession, sessionCookies } from "./session.ts";
import { type AccessToken, VerifyError, verifyAccessToken } from "./verify.ts";
import { authorizeUrl, exchangeCode, logoutUrl, WorkosUnavailable } from "./workos.ts";

const LOGIN_LIFETIME = 60 * 10;

type LoginAttempt = { state: string; verifier: string; returnTo: string; expiresAt: number };

function randomToken(): string {
	return base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * ログイン後の戻り先。自分のアプリの中だけを許し、それ以外はトップに置き換える。
 * パスだけを返すと「//よそのサイト」になりうるので、必ず絶対 URL で返す。
 */
export function safeReturnTo(value: string | null): string {
	const top = `${env.APP_ORIGIN}/`;
	try {
		const url = new URL(value ?? "/", top);
		return url.origin === env.APP_ORIGIN ? url.href : top;
	} catch {
		return top;
	}
}

export async function login(request: Request): Promise<Response> {
	const attempt: LoginAttempt = {
		state: randomToken(),
		verifier: randomToken(),
		returnTo: safeReturnTo(new URL(request.url).searchParams.get("return_to")),
		expiresAt: Date.now() + LOGIN_LIFETIME * 1000,
	};
	const sealed = await seal(JSON.stringify(attempt), LOGIN_COOKIE, env.COOKIE_KEY);
	return redirect(await authorizeUrl(attempt.state, attempt.verifier), [
		setCookie(LOGIN_COOKIE, sealed, LOGIN_LIFETIME),
	]);
}

async function readAttempt(request: Request): Promise<LoginAttempt | undefined> {
	const sealed = readCookie(request, LOGIN_COOKIE);
	const plain = sealed && (await unseal(sealed, LOGIN_COOKIE, env.COOKIE_KEY));
	if (!plain) return undefined;
	// 自分で暗号化して入れた値なので、形はここで決めてよい。
	const attempt = JSON.parse(plain) as LoginAttempt;
	return attempt.expiresAt > Date.now() ? attempt : undefined;
}

function loginFailed(reason: string): Response {
	console.log({ event: "login_failed", reason });
	return redirect("/?login=failed", [clearCookie(LOGIN_COOKIE)]);
}

export async function callback(request: Request): Promise<Response> {
	const params = new URL(request.url).searchParams;
	const attempt = await readAttempt(request);
	if (!attempt) return loginFailed("no_attempt");
	if (params.get("state") !== attempt.state) return loginFailed("state_mismatch");
	const code = params.get("code");
	if (!code) return loginFailed("no_code");

	let cookies: string[];
	let token: AccessToken;
	try {
		const tokens = await exchangeCode(code, attempt.verifier);
		token = await verifyAccessToken(tokens.accessToken);
		cookies = await sessionCookies(tokens);
	} catch (error) {
		// 利用者には理由を分けて見せない。見分けるのはログだけ。
		if (error instanceof VerifyError) return loginFailed(error.reason);
		if (error instanceof WorkosUnavailable) return loginFailed("workos_unavailable");
		return loginFailed("exchange_failed");
	}
	// 行を作るのはここだけ。すでに行があれば、停止中や退会中の印を消さない。
	await env.DB.prepare(
		"INSERT INTO users (id, created_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
	)
		.bind(token.userId, Math.floor(Date.now() / 1000))
		.run();
	return redirect(attempt.returnTo, [clearCookie(LOGIN_COOKIE), ...cookies]);
}

export async function logout(request: Request): Promise<Response> {
	const access = readCookie(request, ACCESS_COOKIE);
	let location = "/";
	if (access) {
		try {
			// 期限が切れていても署名は確かめ、WorkOS 側のセッションも終わらせる。
			const { sessionId } = await verifyAccessToken(access, { allowExpired: true });
			location = logoutUrl(sessionId);
		} catch {
			// 読めないトークンなら、手元の Cookie を消すだけにする。
		}
	}
	return redirect(location, clearedSession());
}
