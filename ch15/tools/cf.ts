import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** 手元の PC から D1 を叩く。既定は手元の写し。--remote を付けたときだけ公開先。 */
export type Target = { database: string; remote: boolean; write: boolean };
export type Exec = (args: string[], env: Record<string, string | undefined>) => Promise<string>;

export const realExec: Exec = async (args, env) =>
	(await promisify(execFile)("cf", args, { env, maxBuffer: 16 * 1024 * 1024 })).stdout;

/** 公開先に使う鍵は、読む仕事と書く仕事で別の環境変数に入れておく。 */
function environment(target: Target): Record<string, string | undefined> {
	const { CF_READ_TOKEN, CF_WRITE_TOKEN, CLOUDFLARE_API_TOKEN: _, ...rest } = process.env;
	if (!target.remote) return rest;
	const name = target.write ? "CF_WRITE_TOKEN" : "CF_READ_TOKEN";
	const token = target.write ? CF_WRITE_TOKEN : CF_READ_TOKEN;
	if (!token) throw new Error(`${name} がありません`);
	return { ...rest, CLOUDFLARE_API_TOKEN: token };
}

/** 値は SQL の文に埋め込まず、--params で渡す。渡した値はすべて文字列になる。 */
export async function sql(
	target: Target,
	text: string,
	params: string[] = [],
	exec: Exec = realExec,
): Promise<unknown[][]> {
	const args = ["d1", "raw", target.database, "--sql", text];
	for (const value of params) args.push("--params", value);
	if (!target.remote) args.push("--local");
	const out = JSON.parse(await exec(args, environment(target))) as {
		success: boolean;
		results: { rows: unknown[][] };
	}[];
	if (!out[0]?.success) throw new Error("query_failed");
	return out[0].results.rows;
}
