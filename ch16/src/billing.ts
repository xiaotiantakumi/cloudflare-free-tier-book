import { env } from "cloudflare:workers";

type Right = { userId: string; paidUntil: number };

/** 期限が違うときだけ書く。同じ知らせが何度来ても、書く行は増えない。 */
export async function grant({ userId, paidUntil }: Right): Promise<number> {
	const { meta } = await env.DB.prepare(
		`INSERT INTO access (user_id, paid_until) VALUES (?1, ?2)
		 ON CONFLICT DO UPDATE SET paid_until = excluded.paid_until
		 WHERE paid_until IS NOT excluded.paid_until`,
	)
		.bind(userId, paidUntil)
		.run();
	return meta.changes;
}

/** 1日1回。支払いの会社の一覧を見て、届かなかった分を直す。 */
export async function reconcile(): Promise<{ fixed: number }> {
	const response = await fetch(env.BILLING_URL);
	if (!response.ok) throw new Error(`billing_${response.status}`);
	let fixed = 0;
	for (const right of await response.json<Right[]>()) fixed += await grant(right);
	return { fixed };
}
