// R2 への出入り口。書く・一覧・分けて送るは、必ずここで枠を取ってから行う。
import { reserve, type Sql, usedToday } from "../quota.ts";

/** R2 を操作する相手。Worker の中では R2 そのもの、試験では回数を数える代わりになる。 */
export type Files = {
	get(key: string): Promise<Uint8Array | null>;
	/** parts が1つなら1回で、2つ以上なら分けて送る。 */
	send(key: string, parts: Uint8Array[]): Promise<void>;
	delete(key: string): Promise<void>;
	list(prefix: string, cursor?: string): Promise<{ keys: string[]; cursor?: string }>;
};
export type FileItem = { key: string; parts: Uint8Array[] };

/**
 * R2 の無料の枠だけなら1日3万回まで置ける（31日で93万回）。
 * 1回置くと台帳に3行書くので、D1 の1日10万行を使い切らないように1万回にしておく。
 */
export const WRITES_PER_DAY = 10_000;

export class StorageFull extends Error {
	constructor(bytes: number) {
		super(`あと${bytes}バイトを置くと、保存の上限を超えます`);
	}
}

/** 書き込みに数えられる操作の数。分けて送ると、始める・終えるの2回が増える。 */
const operations = ({ parts }: FileItem) => (parts.length > 1 ? parts.length + 2 : 1);
const sizeOf = ({ parts }: FileItem) => parts.reduce((sum, part) => sum + part.byteLength, 0);
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

/** 置く前に、全部を台帳に載せる。1つでも入らなければ、どれも載せない。 */
async function book(sql: Sql, items: FileItem[]): Promise<void> {
	const rows = items.map((item) => ({ key: item.key, size: sizeOf(item) }));
	try {
		// 上書きに失敗すると前のファイルが残るので、大きいほうの大きさで数えておく。
		await sql(
			`INSERT INTO r2_objects (key, size)
			 SELECT value ->> 'key', value ->> 'size' FROM json_each(?1) WHERE true
			 ON CONFLICT (key) DO UPDATE SET size = max(size, excluded.size)`,
			[JSON.stringify(rows)],
		);
	} catch (error) {
		if (!String(error).includes("bytes <= cap")) throw error;
		throw new StorageFull(total(rows.map(({ size }) => size)));
	}
}

export function openFiles(files: Files, sql: Sql, writesPerDay = WRITES_PER_DAY) {
	return {
		/** 読み取りは数えない。1日10万回で止まる Worker の後ろに置くことで守る。 */
		get: (key: string) => files.get(key),

		async putAll(items: FileItem[], onPut?: (key: string) => Promise<void>): Promise<void> {
			if (items.length === 0) return;
			await reserve(sql, "r2_write", total(items.map(operations)), writesPerDay);
			await book(sql, items);
			for (const { key, parts } of items) {
				await files.send(key, parts);
				await onPut?.(key);
			}
		},

		writesLeft: async () => writesPerDay - (await usedToday(sql, "r2_write")),

		/** 消す操作は無料なので数えない。台帳から外すのは、消せたあと。 */
		async delete(key: string): Promise<void> {
			await files.delete(key);
			await sql("DELETE FROM r2_objects WHERE key = ?1", [key]);
		},

		async list(prefix = ""): Promise<string[]> {
			const keys: string[] = [];
			let cursor: string | undefined;
			do {
				await reserve(sql, "r2_write", 1, writesPerDay);
				const page = await files.list(prefix, cursor);
				keys.push(...page.keys);
				cursor = page.cursor;
			} while (cursor);
			return keys;
		},

		async stored(): Promise<number> {
			const [row] = await sql("SELECT bytes FROM r2_total", []);
			return Number(row?.bytes ?? 0);
		},
	};
}
export type FileGate = ReturnType<typeof openFiles>;
