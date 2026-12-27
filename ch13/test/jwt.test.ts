import { env } from "cloudflare:workers";
import { base64url, exportSPKI, generateKeyPair, importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { verifyAccessToken } from "../src/auth/verify.ts";
import { addUser, Browser, signed } from "./helpers.ts";

beforeAll(() => addUser("user_A"));

const claims = () => ({
	iss: env.WORKOS_ISSUER,
	client_id: env.WORKOS_CLIENT_ID,
	sub: "user_A",
	sid: "session_x",
	iat: Math.floor(Date.now() / 1000),
	exp: Math.floor(Date.now() / 1000) + 300,
});

async function jwks(): Promise<{ keys: JsonWebKey[] }> {
	return (await fetch(`${env.WORKOS_API}/sso/jwks/${env.WORKOS_CLIENT_ID}`)).json();
}

async function reasonOf(token: string): Promise<string> {
	return verifyAccessToken(token).then(
		() => "accepted",
		(error) => error.reason,
	);
}

describe("偽物の JWT を手元の検証に渡す", () => {
	it("正しいものは通る", async () => {
		expect(await verifyAccessToken(await signed())).toEqual({
			userId: "user_A",
			sessionId: "session_x",
		});
	});

	it("攻撃者が自分の鍵で署名し、本物の鍵の名前（kid）を名乗る", async () => {
		const { privateKey } = await generateKeyPair("RS256");
		const token = await new SignJWT(claims())
			.setProtectedHeader({ alg: "RS256", kid: "key_1" })
			.sign(privateKey);
		expect(await reasonOf(token)).toBe("bad_signature");
	});

	it("攻撃者が自分の鍵の置き場所を jku と jwk に書いて付ける", async () => {
		const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
		const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey;
		const token = await new SignJWT(claims())
			.setProtectedHeader({
				alg: "RS256",
				kid: "attacker",
				jku: "https://evil.example/jwks.json",
				jwk: { kty: "RSA", n: jwk.n, e: jwk.e } as never,
			})
			.sign(privateKey);
		expect(await reasonOf(token)).toBe("unknown_key");
	});

	it("署名方式を HS256 にすり替え、公開鍵の文字列を合言葉にして署名する", async () => {
		const [jwk] = (await jwks()).keys;
		const publicKey = await importJWK(jwk as never, "RS256", { extractable: true });
		const pem = await exportSPKI(publicKey as CryptoKey);
		const token = await new SignJWT(claims())
			.setProtectedHeader({ alg: "HS256", kid: "key_1" })
			.sign(new TextEncoder().encode(pem));
		expect(await reasonOf(token)).toBe("bad_alg");
	});

	it("署名なし（alg: none）にする", async () => {
		const part = (value: unknown) => base64url.encode(JSON.stringify(value));
		expect(await reasonOf(`${part({ alg: "none" })}.${part(claims())}.`)).toBe("bad_alg");
	});

	it("本物のトークンの sub だけを他人の ID に書き換える", async () => {
		const [head, , signature] = (await signed()).split(".");
		const body = base64url.encode(JSON.stringify({ ...claims(), sub: "user_B" }));
		expect(await reasonOf(`${head}.${body}.${signature}`)).toBe("bad_signature");
	});

	it("期限の切れた本物を使う", async () => {
		expect(await reasonOf(await signed({}, -1))).toBe("expired");
	});

	it("同じ発行者が、別のアプリ向けに出したものを使う", async () => {
		expect(await reasonOf(await signed({ client_id: "client_other" }))).toBe("bad_claims");
	});

	it("発行者の名前が違う", async () => {
		expect(await reasonOf(await signed({ iss: "https://api.workos.com/" }))).toBe("bad_claims");
	});

	it("sub・sid・client_id・exp のどれかが無い", async () => {
		expect(await reasonOf(await signed({ sub: null }))).toBe("bad_claims");
		expect(await reasonOf(await signed({ sid: null }))).toBe("bad_claims");
		expect(await reasonOf(await signed({ client_id: null }))).toBe("bad_claims");
		expect(await reasonOf(await signed({ exp: null }))).toBe("bad_claims");
	});

	it("JWT の形をしていない", async () => {
		expect(await reasonOf("abc")).toBe("malformed");
	});

	it("API に送ると 401 になり、Cookie が消される", async () => {
		const browser = new Browser();
		browser.cookies.set("__Host-at", await signed({ client_id: "client_other" }));
		expect((await browser.request("/api/me")).status).toBe(401);
		expect(browser.cookies.size).toBe(0);
	});
});

describe("ログ", () => {
	it("失敗しても、トークンの中身を出さない", async () => {
		const lines: string[] = [];
		const spy = vi.spyOn(console, "log").mockImplementation((line) => {
			lines.push(JSON.stringify(line));
		});
		const browser = new Browser();
		await browser.login();
		const token = await signed({}, -60);
		browser.cookies.set("__Host-at", token);
		await browser.request("/api/me");
		spy.mockRestore();
		expect(lines).toEqual(['{"event":"auth_failed","reason":"expired"}']);
	});
});
