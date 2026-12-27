import { reserve, type Sql, usedToday } from "../../src/quota.ts";

/** KV を操作する相手。手元のコマンドでは cf、試験では Worker の KV になる。 */
export type Kv = {
	get(key: string): Promise<Uint8Array | null>;
	put(key: string, value: Uint8Array, seconds?: number): Promise<void>;
	delete(key: string): Promise<void>;
	list(cursor?: string): Promise<{ keys: string[]; cursor?: string }>;
};
export type Item = { key: string; value: Uint8Array; seconds?: number };

/** 公式の枠はどれも1日1,000回。手で直す分として100回を残す。 */
export const KV_LIMITS = { write: 900, delete: 900, list: 900 };

/** KV への出入り口。書く・消す・一覧は、必ずここで数えてから行う。 */
export function openGate(kv: Kv, sql: Sql, limits = KV_LIMITS) {
	return {
		get: (key: string) => kv.get(key),
		writesLeft: async () => limits.write - (await usedToday(sql, "kv_write")),
		deletesLeft: async () => limits.delete - (await usedToday(sql, "kv_delete")),

		/** 先に全部の分の枠を取る。足りなければ1つも書かない。 */
		async putAll(items: Item[], onPut?: (key: string) => Promise<void>): Promise<void> {
			await reserve(sql, "kv_write", items.length, limits.write);
			for (const { key, value, seconds } of items) {
				await kv.put(key, value, seconds);
				await onPut?.(key);
			}
		},

		/** 控えから外すのが先。逆だと、間で止まったときに、もうない中身を「送った」と覚え続ける。 */
		async deleteAll(keys: string[], forget?: (key: string) => Promise<void>): Promise<void> {
			await reserve(sql, "kv_delete", keys.length, limits.delete);
			for (const key of keys) {
				await forget?.(key);
				await kv.delete(key);
			}
		},

		async list(): Promise<string[]> {
			const keys: string[] = [];
			let cursor: string | undefined;
			do {
				await reserve(sql, "kv_list", 1, limits.list);
				const page = await kv.list(cursor);
				keys.push(...page.keys);
				cursor = page.cursor;
			} while (cursor);
			return keys;
		},
	};
}
export type Gate = ReturnType<typeof openGate>;
