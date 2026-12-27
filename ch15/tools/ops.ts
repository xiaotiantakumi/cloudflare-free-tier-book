/** 管理画面の代わりのコマンド（H2）。
 *  npm run ops -- stats
 *  npm run ops -- enqueue search-index "本文"
 *  公開先に向けるときは --remote。書き換えるときは、さらに --yes が要る。
 */
import { type Exec, realExec, sql, type Target } from "./cf.ts";

const DATABASE = process.env.D1_ID ?? "00000000-0000-4000-8000-000000000015";

const COMMANDS = {
	stats: {
		write: false,
		args: 0,
		sql: "SELECT status, COUNT(*) FROM jobs GROUP BY status ORDER BY status",
	},
	enqueue: {
		write: true,
		args: 2,
		sql: "INSERT INTO jobs (kind, input) VALUES (?, ?) RETURNING id",
	},
	retry: {
		write: true,
		args: 1,
		sql: "UPDATE jobs SET status = 'waiting', tries = 0 WHERE id = ? AND status = 'failed' RETURNING id",
	},
} as const;

export async function run(argv: string[], exec: Exec = realExec): Promise<unknown[][]> {
	const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
	const [name = "", ...params] = argv.filter((arg) => !arg.startsWith("--"));
	const command = COMMANDS[name as keyof typeof COMMANDS];
	if (!command || params.length !== command.args) {
		throw new Error(`使い方: ${Object.keys(COMMANDS).join(" | ")} [--remote] [--yes]`);
	}
	const target: Target = {
		database: DATABASE,
		remote: flags.has("--remote"),
		write: command.write,
	};
	if (target.remote && target.write && !flags.has("--yes")) {
		throw new Error("公開先を書き換えます。よければ --yes を付けてください");
	}
	return sql(target, command.sql, params, exec);
}

if (import.meta.main) {
	try {
		console.log(JSON.stringify(await run(process.argv.slice(2))));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
