import { env } from "cloudflare:workers";
import type { Row, Sql } from "../quota.ts";
import { type Files, openFiles } from "./guard.ts";

export const workerSql: Sql = async (sql, params) => {
	const { results } = await env.DB.prepare(sql)
		.bind(...params)
		.all<Row>();
	return results;
};

/** R2 のバケットのうち、このアプリが使う操作だけ。 */
export type Bucket = {
	get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
	put(key: string, value: Uint8Array): Promise<R2Object | null>;
	delete(key: string): Promise<void>;
	list(options: { prefix: string; cursor?: string }): Promise<R2Objects>;
	createMultipartUpload(key: string): Promise<{
		uploadPart(partNumber: number, value: Uint8Array): Promise<R2UploadedPart>;
		complete(parts: R2UploadedPart[]): Promise<R2Object>;
		abort(): Promise<void>;
	}>;
};

export function bucketFiles(bucket: Bucket): Files {
	return {
		async get(key) {
			const object = await bucket.get(key);
			return object && new Uint8Array(await object.arrayBuffer());
		},
		async send(key, parts) {
			const [first = new Uint8Array(), ...rest] = parts;
			if (rest.length === 0) {
				await bucket.put(key, first);
				return;
			}
			const upload = await bucket.createMultipartUpload(key);
			try {
				const uploaded = [];
				for (const [i, part] of parts.entries()) {
					uploaded.push(await upload.uploadPart(i + 1, part));
				}
				await upload.complete(uploaded);
			} catch (error) {
				// 途中の分も保存に数えられるので、片づけてから失敗を伝える。
				await upload.abort();
				throw error;
			}
		},
		delete: (key) => bucket.delete(key),
		async list(prefix, cursor) {
			const page = await bucket.list(cursor ? { prefix, cursor } : { prefix });
			const keys = page.objects.map((object) => object.key);
			return page.truncated ? { keys, cursor: page.cursor } : { keys };
		},
	};
}

/** Worker の中で R2 に書くときは、必ずこれを使う。env.FILES に直接書かない。 */
export const workerFiles = () => openFiles(bucketFiles(env.FILES), workerSql);

/** 使った量。1日1回ログに出し、管理画面の数字と見比べる。 */
export async function fileUsage(): Promise<Row> {
	const [row] = await workerSql(
		`SELECT bytes, cap, (SELECT count(*) FROM r2_objects) AS files,
		 (SELECT coalesce(sum(used), 0) FROM quota_usage WHERE kind = 'r2_write'
		   AND day > date('now', '-31 days')) AS writes_in_31_days
		 FROM r2_total`,
		[],
	);
	return row ?? {};
}
