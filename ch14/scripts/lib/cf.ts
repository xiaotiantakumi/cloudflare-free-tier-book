import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Files } from "../../src/files/guard.ts";
import type { Row, Sql } from "../../src/quota.ts";
import type { Kv } from "./gate.ts";

export type Target = { name: string; kv: string; db: string; bucket: string; flags: string[] };

type Output = { code: number; stdout: Buffer; stderr: string };

/** cf を1回動かす。シェルを通さないので、値の中の記号が命令として読まれることはない。 */
function run(args: string[]): Promise<Output> {
	return new Promise((resolve) => {
		const options = { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 } as const;
		execFile("cf", args, options, (error, stdout, stderr) => {
			resolve({ code: error ? 1 : 0, stdout, stderr: stderr.toString() });
		});
	});
}

async function cf(args: string[]): Promise<Output> {
	const output = await run(args);
	if (output.code !== 0) throw new Error(`cf ${args.slice(0, 3).join(" ")}: ${output.stderr}`);
	return output;
}

/** 一覧の続きの位置は、標準エラーの result_info に出る。 */
function nextCursor(stderr: string): { cursor?: string } {
	const info = stderr.match(/^result_info: (.*)$/m)?.[1];
	const { cursor } = info ? (JSON.parse(info) as { cursor?: string }) : {};
	return cursor ? { cursor } : {};
}

/** 値はファイルで渡す。引数に入れると、長さの上限と文字コードに引っかかる。 */
async function withFile(
	value: Uint8Array,
	action: (file: string) => Promise<Output>,
): Promise<void> {
	const folder = await mkdtemp(join(tmpdir(), "note-"));
	try {
		const file = join(folder, "value");
		await writeFile(file, value);
		await action(file);
	} finally {
		await rm(folder, { recursive: true });
	}
}

export function cfSql({ db, flags }: Target): Sql {
	return async (sql, params) => {
		const body = JSON.stringify({ sql, params });
		const { stdout } = await cf(["d1", "raw", db, "--body", body, ...flags]);
		const [result] = JSON.parse(stdout.toString()) as {
			results: { columns: string[]; rows: Row[string][][] };
		}[];
		const { columns = [], rows = [] } = result?.results ?? {};
		return rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i] ?? null])));
	};
}

export function cfKv({ kv, flags }: Target): Kv {
	const at = ["--namespace-id", kv, ...flags];
	return {
		async get(key) {
			const output = await run(["kv", "keys", "get", key, ...at]);
			if (output.code === 0) return new Uint8Array(output.stdout);
			if (output.stderr.includes('"status":404')) return null;
			throw new Error(output.stderr);
		},
		async put(key, value, seconds) {
			if (seconds) {
				// cf 1.4.0 の kv keys put は、--local だと期限を付けずに書く。bulk-put なら付く。
				const pair = { key, value: Buffer.from(value).toString("base64"), base64: true };
				const body = JSON.stringify([{ ...pair, expiration_ttl: seconds }]);
				await cf(["kv", "keys", "bulk-put", "--body", body, ...at]);
				return;
			}
			await withFile(value, (file) => cf(["kv", "keys", "put", key, "--file", file, ...at]));
		},
		async delete(key) {
			await cf(["kv", "keys", "delete", key, "--force", ...at]);
		},
		async list(cursor) {
			const next = cursor ? ["--cursor", cursor] : [];
			const { stdout, stderr } = await cf(["kv", "keys", "list", ...next, ...at]);
			const keys = (JSON.parse(stdout.toString()) as { name: string }[]).map((k) => k.name);
			return { keys, ...nextCursor(stderr) };
		},
	};
}

export function cfFiles({ bucket, flags }: Target): Files {
	const at = ["--bucket-name", bucket, ...flags];
	return {
		async get(key) {
			const output = await run(["r2", "objects", "get", key, ...at]);
			if (output.code === 0) return new Uint8Array(output.stdout);
			if (output.stderr.includes('"status":404')) return null;
			throw new Error(output.stderr);
		},
		async send(key, [value, ...rest]) {
			if (!value || rest.length > 0) throw new Error("このコマンドは、分けて送れません");
			await withFile(value, (file) => cf(["r2", "objects", "put", key, "--file", file, ...at]));
		},
		async delete(key) {
			await cf(["r2", "objects", "delete", key, "--force", ...at]);
		},
		async list(prefix, cursor) {
			const page = ["--prefix", prefix, "--per-page", "1000"];
			const next = cursor ? ["--cursor", cursor] : [];
			const { stdout, stderr } = await cf(["r2", "objects", "list", ...page, ...next, ...at]);
			const keys = (JSON.parse(stdout.toString()) as { key: string }[]).map((o) => o.key);
			return { keys, ...nextCursor(stderr) };
		},
	};
}
