// 枠が尽きた日の動きを試すための小さな道具。ログインを省いているので、このまま公開しない。
import { env } from "cloudflare:workers";
import { grant, reconcile } from "./billing.ts";
import { allowed, record } from "./budget.ts";
import { failed, nextReset } from "./limits.ts";
import { signup } from "./signup.ts";

type Body = { userId?: unknown; questionId?: unknown; paidUntil?: unknown };

const ID = /^\w{1,40}$/;
const id = (value: unknown) => (typeof value === "string" && ID.test(value) ? value : undefined);

const paused = () => Response.json({ error: "writes_paused", until: nextReset() }, { status: 503 });

async function route(request: Request): Promise<Response> {
	const { pathname } = new URL(request.url);
	if (request.method === "GET" && pathname === "/api/today") {
		const users = await env.DB.prepare(
			"SELECT value FROM counters WHERE name = 'users'",
		).first<number>("value");
		return Response.json({ question: "D1 の枠が戻るのは、日本時間の何時ですか", users });
	}
	if (request.method !== "POST") return Response.json({ error: "not_found" }, { status: 404 });

	const body = await request.json<Body>().catch((): Body => ({}));
	const userId = id(body.userId);
	if (!userId) return Response.json({ error: "bad_request" }, { status: 400 });

	if (pathname === "/api/notify") {
		// 本物の Stripe の通知は署名で確かめる（第5章）。ここは合言葉で代える。
		if (request.headers.get("Authorization") !== `Bearer ${env.NOTIFY_KEY}`) {
			return Response.json({ error: "forbidden" }, { status: 403 });
		}
		const rows = await grant({ userId, paidUntil: Number(body.paidUntil) || 0 });
		// 止めない操作も、数えるだけは数える。全体の9割の線を働かせるため。
		await record("notify", rows);
		return Response.json({ result: "ok" });
	}
	if (pathname === "/api/signup") {
		if (!(await allowed("signup"))) return paused();
		const { result, rows } = await signup(userId, Number(env.MAX_USERS));
		await record("signup", rows);
		return Response.json({ result }, { status: result === "full" ? 403 : 200 });
	}
	const questionId = id(body.questionId);
	if (pathname === "/api/answer" && questionId) {
		if (!(await allowed("answer"))) return paused();
		const { meta } = await env.DB.prepare(
			"INSERT INTO answers (user_id, question_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
		)
			.bind(userId, questionId)
			.run();
		await record("answer", meta.rows_written);
		return Response.json({ result: "ok" });
	}
	return Response.json({ error: "not_found" }, { status: 404 });
}

export default {
	async fetch(request): Promise<Response> {
		try {
			return await route(request);
		} catch (error) {
			return failed(error);
		}
	},

	async scheduled(): Promise<void> {
		console.log({ event: "reconcile", ...(await reconcile()) });
	},
} satisfies ExportedHandler;
