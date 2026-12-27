import { env } from "cloudflare:workers";

function headers(cookies: string[]): Headers {
	const result = new Headers({ "Cache-Control": "no-store" });
	for (const cookie of cookies) {
		result.append("Set-Cookie", cookie);
	}
	return result;
}

export function json(body: unknown, status = 200, cookies: string[] = []): Response {
	return Response.json(body, { status, headers: headers(cookies) });
}

export function redirect(location: string, cookies: string[] = []): Response {
	const result = headers(cookies);
	result.set("Location", location);
	return new Response(null, { status: 303, headers: result });
}

/** 本文を、決めた大きさまでだけ読む。超えたら読むのをやめて undefined を返す。 */
export async function readBody(request: Request, limit: number): Promise<string | undefined> {
	if (!request.body) return "";
	const body: AsyncIterable<Uint8Array> = request.body;
	const decoder = new TextDecoder();
	let size = 0;
	let text = "";
	for await (const chunk of body) {
		size += chunk.byteLength;
		if (size > limit) return undefined;
		text += decoder.decode(chunk, { stream: true });
	}
	return text + decoder.decode();
}

/** 画面の操作から届く POST が、自分の画面から出たものかを見る。 */
export function isSameOrigin(request: Request): boolean {
	return request.headers.get("Origin") === env.APP_ORIGIN;
}
