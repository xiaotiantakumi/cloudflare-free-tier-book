// 解説ノートを手元から公開する。使い方: npm run notes -- publish [--remote]
import { NOTICE_KEY } from "../src/notes/format.ts";
import { QuotaFull } from "../src/quota.ts";
import { cfKv, cfSql, type Target } from "./lib/cf.ts";
import { loadSent, readNotes, saveSent } from "./lib/folder.ts";
import { openGate } from "./lib/gate.ts";
import { check, publish, sweep } from "./lib/publish.ts";

const args = process.argv.slice(2).filter((arg) => arg !== "--remote");
const remote = process.argv.includes("--remote");

/** 何も付けなければ手元。公開先に書くのは --remote を付けたときだけ。 */
const target: Target = remote
	? {
			// 控えは置き場ごとに分ける。本番と検証用で混ぜると、送っていないのに「送った」と覚える。
			name: process.env.NOTES_KV_ID!,
			kv: process.env.NOTES_KV_ID!,
			db: process.env.DRILL_DB_ID!,
			flags: [],
		}
	: {
			name: "local",
			kv: "00000000-0000-4000-8000-000000000010",
			db: "00000000-0000-4000-8000-000000000001",
			flags: ["--local", "--mode", "fake"],
		};
if (!target.kv || !target.db) throw new Error("NOTES_KV_ID と DRILL_DB_ID を設定してください");

const sql = cfSql(target);
const gate = openGate(cfKv(target), sql);
const path = `notes/.sent/${target.name}.json`;
const sent = await loadSent(path);
const save = () => saveSent(path, sent);

const COMMANDS: Record<string, () => Promise<unknown>> = {
	publish: async () => publish(await readNotes("notes/pages"), sent, gate, save),
	sweep: async () => sweep(sent, gate, save),
	check: async () => check(sent, gate),
	/** 例: notice 24 "今夜22時から1時間、点検で止まります" */
	notice: async () => {
		const seconds = Number(args[1]) * 60 * 60;
		const text = args[2];
		if (!(seconds >= 60) || !text) throw new Error("時間と文を指定してください");
		await gate.putAll([{ key: NOTICE_KEY, value: new TextEncoder().encode(text), seconds }]);
		return { written: 1 };
	},
	usage: async () => sql("SELECT * FROM quota_usage ORDER BY day DESC, kind LIMIT 20", []),
};

const command = COMMANDS[args[0] ?? ""];
if (!command) throw new Error(`使えるのは ${Object.keys(COMMANDS).join("、")} です`);
try {
	console.log(await command());
	console.log({ 今日あと書ける回数: await gate.writesLeft() });
} catch (error) {
	if (!(error instanceof QuotaFull)) throw error;
	console.error(`${error.message}。日本時間の朝9時を過ぎたら、同じコマンドをもう一度`);
	process.exitCode = 1;
}
