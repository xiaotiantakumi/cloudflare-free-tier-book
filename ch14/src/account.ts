import { env } from "cloudflare:workers";
import { clearedSession } from "./auth/session.ts";
import { deleteWorkosUser } from "./auth/workos.ts";
import { stripe } from "./billing/stripe.ts";
import { json } from "./http.ts";
import { requireMember } from "./users.ts";

export async function requestDeletion(request: Request, ctx: ExecutionContext): Promise<Response> {
	const member = await requireMember(request);
	if (member instanceof Response) return member;
	// 先に印だけを付ける。この時点で、会員向けの操作は全部断られるようになる。
	await env.DB.prepare("UPDATE users SET status = 'deleting' WHERE id = ?")
		.bind(member.userId)
		.run();
	ctx.waitUntil(tryDelete(member.userId));
	return json({ result: "accepted" }, 202, clearedSession());
}

async function tryDelete(userId: string): Promise<boolean> {
	try {
		await deleteAccount(userId);
		return true;
	} catch (error) {
		// 印が残っているので、次の定期実行が最初からやり直す。
		console.error({ event: "deletion_failed", message: String(error) });
		return false;
	}
}

/** どこで失敗しても、もう一度最初から呼べば続きが進む。D1 の行は必ず最後に消す。 */
export async function deleteAccount(userId: string): Promise<void> {
	const row = await env.DB.prepare("SELECT customer_id FROM customers WHERE user_id = ?")
		.bind(userId)
		.first<{ customer_id: string }>();
	if (row) {
		const customer = row.customer_id;
		// 開いたままの支払い画面から、退会した後に契約できないようにする。
		const open = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
		for (const session of open.data) await stripe.checkout.sessions.expire(session.id);
		// 既定の一覧に入らないのは、解約が済んだ契約だけ。最初の支払いが済まないまま期限が切れた契約は
		// 入ってくるが、もう終わっていて請求も起きないので、解約を頼まない。
		const { data } = await stripe.subscriptions.list({ customer, limit: 100 });
		for (const { id, status } of data) {
			if (status !== "incomplete_expired") await stripe.subscriptions.cancel(id);
		}
	}
	await deleteWorkosUser(userId);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM plays WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM progress WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM ai_usage WHERE who = ?").bind(userId),
		env.DB.prepare("DELETE FROM note_reads WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM subscriptions WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM customers WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId),
	]);
}

export async function resumeDeletions(): Promise<{ deleted: number; failed: number }> {
	const { results } = await env.DB.prepare(
		"SELECT id FROM users WHERE status = 'deleting' ORDER BY created_at LIMIT 3",
	).all<{ id: string }>();
	let deleted = 0;
	for (const { id } of results) {
		if (await tryDelete(id)) deleted++;
	}
	return { deleted, failed: results.length - deleted };
}
