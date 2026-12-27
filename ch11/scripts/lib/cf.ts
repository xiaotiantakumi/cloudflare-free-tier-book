import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row, Sql } from "../../src/quota.ts";
import type { Kv } from "./gate.ts";

export type Target = { name: string; kv: string; db: string; flags: string[] };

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
			// 値はファイルで渡す。引数に入れると、長さの上限と文字コードに引っかかる。
			const folder = await mkdtemp(join(tmpdir(), "note-"));
			try {
				const file = join(folder, "value");
				await writeFile(file, value);
				await cf(["kv", "keys", "put", key, "--file", file, ...at]);
			} finally {
				await rm(folder, { recursive: true });
			}
		},
		async delete(key) {
			await cf(["kv", "keys", "delete", key, "--force", ...at]);
		},
		async list(cursor) {
			const next = cursor ? ["--cursor", cursor] : [];
			const { stdout, stderr } = await cf(["kv", "keys", "list", ...next, ...at]);
			const keys = (JSON.parse(stdout.toString()) as { name: string }[]).map((k) => k.name);
			// 続きの位置は、標準エラーの result_info に出る。
			const info = stderr.match(/^result_info: (.*)$/m)?.[1];
			const parsed = info ? (JSON.parse(info) as { cursor?: string }) : {};
			return { keys, ...(parsed.cursor && { cursor: parsed.cursor }) };
		},
	};
}
