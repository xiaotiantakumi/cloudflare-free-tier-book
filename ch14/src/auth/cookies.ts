export const ACCESS_COOKIE = "__Host-at";
export const REFRESH_COOKIE = "__Host-rt";
export const LOGIN_COOKIE = "__Host-login";
/** 画面の JavaScript が読む目印。ログイン中かもしれない、というだけで、権利の証明には使わない。 */
export const HINT_COOKIE = "signed_in";

export function readCookie(request: Request, name: string): string | undefined {
	const header = request.headers.get("Cookie") ?? "";
	for (const part of header.split(";")) {
		const at = part.indexOf("=");
		if (at > 0 && part.slice(0, at).trim() === name) {
			return part.slice(at + 1).trim();
		}
	}
	return undefined;
}

export function setCookie(name: string, value: string, maxAge: number): string {
	return `${name}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}

/** 画面から読めるように、これだけは HttpOnly を付けない。 */
export function hintCookie(maxAge: number): string {
	return `${HINT_COOKIE}=1; Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
}

export function clearCookie(name: string): string {
	return setCookie(name, "", 0);
}
