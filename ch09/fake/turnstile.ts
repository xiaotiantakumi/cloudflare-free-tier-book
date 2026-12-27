// 手元の試験で使う、Turnstile の確認先の代わり。公式の説明にある応答の形だけをまねる。
type Options = { origin: string; secret: string; hostname: string };
type Token = { action: string; hostname: string };

/** 公式の試験用サイトキーが出す、決まった印。 */
const DUMMY = "XXXX.DUMMY.TOKEN.XXXX";

export function createFakeTurnstile(options: Options) {
	const issued = new Map<string, Token>();
	const used = new Set<string>();
	let counter = 0;
	let failWith = 0;
	let dummyAction = "checkout";
	let checks = 0;

	const fail = (code: string) => Response.json({ success: false, "error-codes": [code] });
	const pass = ({ action, hostname }: Token) =>
		Response.json({
			success: true,
			challenge_ts: new Date().toISOString(),
			hostname,
			action,
			"error-codes": [],
		});

	return async (request: Request): Promise<Response> => {
		const { pathname } = new URL(request.url);
		if (pathname === "/__fake/issue") {
			const values = (await request.json()) as Partial<Token>;
			const token = `human_${++counter}`;
			issued.set(token, { action: "checkout", hostname: options.hostname, ...values });
			return Response.json({ token });
		}
		if (pathname === "/__fake/set") {
			({ failWith = 0, dummyAction = "checkout" } = (await request.json()) as {
				failWith?: number;
				dummyAction?: string;
			});
			return Response.json({});
		}
		if (pathname === "/__fake/stats") return Response.json({ checks });
		if (pathname !== "/turnstile/v0/siteverify") return new Response(null, { status: 404 });

		checks++;
		if (failWith) return new Response("fake outage", { status: failWith });
		const form = new URLSearchParams(await request.text());
		if (form.get("secret") !== options.secret) return fail("invalid-input-secret");
		const token = form.get("response") ?? "";
		// 決まった印からは、どちらの部品で取ったかが分からない。質問を試すときは /__fake/set で ask にする。
		if (token === DUMMY) return pass({ action: dummyAction, hostname: options.hostname });
		const known = issued.get(token);
		if (!known) return fail("invalid-input-response");
		// 本物と同じく、1つの印は1回しか使えない。
		if (used.has(token)) return fail("timeout-or-duplicate");
		used.add(token);
		return pass(known);
	};
}
