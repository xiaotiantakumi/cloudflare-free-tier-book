// 手元の試験で使う、WorkOS の代わりの発行者。鍵は起動のたびに作り、外には出さない。
// 公式の説明にある入口と応答の形をまねているだけで、本物の動きを保証するものではない。
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";

type Options = { origin: string; clientId: string; apiKey: string; redirectUri: string };
type SigningKey = { kid: string; privateKey: CryptoKey; publicKey: CryptoKey };
type Login = { userId: string; challenge: string };

const USER = {
	object: "user",
	email: "test-user@example.com",
	first_name: "試験",
	last_name: "太郎",
};

export async function createFakeWorkos(options: Options) {
	const issuer = `${options.origin}/user_management/${options.clientId}`;
	const makeKey = async (kid: string): Promise<SigningKey> => ({
		kid,
		...(await generateKeyPair("RS256")),
	});
	let keys = [await makeKey("key_1")];
	let failWith = 0;
	let cutBody = false;
	let userId = "user_A";
	let counter = 0;
	let lifetime = 300;
	const jwksRequests: number[] = [];
	const deletedUsers = new Set<string>();
	const codes = new Map<string, Login>();
	const sessions = new Map<string, { userId: string; sessionId: string }>();

	const sign = (claims: JWTPayload, seconds = lifetime) => {
		const key = keys[0]!;
		const now = Math.floor(Date.now() / 1000);
		const payload: JWTPayload = {
			iss: issuer,
			client_id: options.clientId,
			jti: crypto.randomUUID(),
			iat: now + Math.min(0, seconds) - 1,
			exp: now + seconds,
			...claims,
		};
		// 試験で null を渡された項目は、そもそも入れない
		const present = Object.entries(payload).filter(([, value]) => value !== null);
		return new SignJWT(Object.fromEntries(present))
			.setProtectedHeader({ alg: "RS256", kid: key.kid })
			.sign(key.privateKey);
	};
	const tokens = async (session: { userId: string; sessionId: string }, refresh: string) =>
		Response.json({
			user: { ...USER, id: session.userId },
			access_token: await sign({ sub: session.userId, sid: session.sessionId }),
			refresh_token: refresh,
		});
	const fail = (error: string, status = 400) => Response.json({ error }, { status });

	async function authenticate(request: Request): Promise<Response> {
		if (failWith) return new Response("fake outage", { status: failWith });
		if (cutBody) return new Response('{"access_token":"途中で切れ');
		const body: Record<string, string> = await request.json();
		if (body.client_id !== options.clientId || body.client_secret !== options.apiKey) {
			return fail("invalid_client", 401);
		}
		if (body.grant_type === "authorization_code") {
			const login = codes.get(body.code ?? "");
			codes.delete(body.code ?? ""); // コードは1回しか使えない
			const digest = await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(body.code_verifier ?? ""),
			);
			const challenge = Buffer.from(digest).toString("base64url");
			if (!login || login.challenge !== challenge) return fail("invalid_grant");
			const refresh = `refresh_${++counter}`;
			const session = { userId: login.userId, sessionId: `session_${counter}` };
			sessions.set(refresh, session);
			return tokens(session, refresh);
		}
		// client_secret 付きの更新では、更新用のトークンは入れ替わらない（公式の説明のとおり）。
		const session = sessions.get(body.refresh_token ?? "");
		if (!session || deletedUsers.has(session.userId)) return fail("invalid_grant");
		return tokens(session, body.refresh_token!);
	}

	async function control(action: string, request: Request): Promise<Response> {
		const body = request.method === "POST" ? ((await request.json()) as any) : {};
		switch (action) {
			case "sign":
				return Response.json({ token: await sign(body.claims ?? {}, body.seconds) });
			case "rotate-key":
				keys = [await makeKey(`key_${++counter}_new`)];
				return Response.json({ kid: keys[0]!.kid });
			case "set":
				failWith = body.failWith ?? failWith;
				cutBody = body.cutBody ?? cutBody;
				userId = body.userId ?? userId;
				lifetime = body.lifetime ?? lifetime;
				return Response.json({ ok: true });
			default:
				return Response.json({
					jwksRequests: jwksRequests.length,
					sessions: sessions.size,
					deletedUsers: [...deletedUsers],
				});
		}
	}

	return async function handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const { pathname } = url;
		if (pathname.startsWith("/__fake/")) return control(pathname.slice(8), request);
		if (pathname === `/sso/jwks/${options.clientId}`) {
			jwksRequests.push(Date.now());
			const list = keys.map(async (key) => ({
				...(await exportJWK(key.publicKey)),
				kid: key.kid,
				alg: "RS256",
				use: "sig",
			}));
			return Response.json({ keys: await Promise.all(list) });
		}
		if (pathname === "/user_management/authorize") {
			// 本物ならここでログイン画面が出る。偽物は、入力が正しければすぐ戻す。
			const query = url.searchParams;
			if (
				query.get("client_id") !== options.clientId ||
				query.get("redirect_uri") !== options.redirectUri ||
				query.get("code_challenge_method") !== "S256"
			) {
				return fail("invalid_request");
			}
			const code = `code_${++counter}`;
			codes.set(code, { userId, challenge: query.get("code_challenge") ?? "" });
			const back = new URL(options.redirectUri);
			back.searchParams.set("code", code);
			back.searchParams.set("state", query.get("state") ?? "");
			return Response.redirect(back.href, 302);
		}
		if (pathname === "/user_management/authenticate") return authenticate(request);
		if (pathname === "/user_management/sessions/logout") {
			const ended = url.searchParams.get("session_id");
			for (const [refresh, session] of sessions) {
				if (session.sessionId === ended) sessions.delete(refresh);
			}
			return Response.redirect(url.searchParams.get("return_to") ?? options.origin, 302);
		}
		const user = pathname.match(/^\/user_management\/users\/(\w+)$/)?.[1];
		if (user && request.method === "DELETE") {
			if (request.headers.get("Authorization") !== `Bearer ${options.apiKey}`) {
				return fail("unauthorized", 401);
			}
			if (failWith) return new Response("fake outage", { status: failWith });
			if (deletedUsers.has(user)) return fail("entity_not_found", 404);
			deletedUsers.add(user);
			return new Response(null, { status: 204 });
		}
		return fail("not_found", 404);
	};
}
