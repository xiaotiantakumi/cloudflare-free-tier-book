// 詳しい解説の下書きを AI に作らせ、人が1問ずつ確かめてから src/guides.json に移す。
//   node scripts/guides.ts draft --dry-run     何を送るかと、使う Neurons の見積もり（AI は呼ばない）
//   node scripts/guides.ts draft --fake        手元の偽の AI に作らせる
//   node scripts/guides.ts draft               cf で本物に作らせる（ログインが要る。枠を使う）
//   node scripts/guides.ts approve q01         1問だけ公開する側に移す
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type Question, questions } from "../src/questions.ts";
import { neurons } from "./neurons.ts";

type Entry = { by: string; of: string; text: string };
type Entries = Record<string, Entry>;

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
/** 偽の AI が作った文の印。approve が断る。 */
const FAKE = "偽の AI";
const PUBLISHED = "src/guides.json";
const DRAFTS = "drafts/guides.json";

const load = (path: string): Entries =>
	existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
const save = (path: string, entries: Entries) =>
	writeFileSync(path, `${JSON.stringify(entries, null, "\t")}\n`);

/** 問題の中身の指紋。問題を直すと変わるので、古い解説に気づける。 */
export const fingerprint = (question: Question) =>
	createHash("sha256").update(JSON.stringify(question)).digest("hex").slice(0, 12);

function bodyFor({ text, choices, answer, explanation }: Question) {
	const content = [
		"次の問題の詳しい解説を、日本語で200字以内で書いてください。ほかの選択肢がなぜ違うかにも触れてください。",
		"数式の記号（LaTeX や Markdown）は使わず、11×5=55 のように、ふつうの文字だけで書いてください。",
		`問題: ${text}`,
		`選択肢: ${choices.join(" / ")}`,
		`正解: ${choices[answer]}`,
		`短い解説: ${explanation}`,
	].join("\n");
	return {
		messages: [{ role: "user", content }],
		max_completion_tokens: 400,
		chat_template_kwargs: { enable_thinking: false },
	};
}

async function generate(question: Question, flag: string | undefined): Promise<string> {
	const body = bodyFor(question);
	if (flag === "--fake") {
		const response = await fetch("http://localhost:8796/run", {
			method: "POST",
			headers: { "cf-consn-model-id": MODEL },
			body: JSON.stringify({ inputs: body, options: {} }),
		});
		return ((await response.json()) as any).choices[0].message.content;
	}
	const args = ["cf", "ai", "run", MODEL, "--body", JSON.stringify(body)];
	const output = JSON.parse(execFileSync("npx", args, { encoding: "utf8" }));
	return (output.result ?? output).choices[0].message.content;
}

async function draft(flag: string | undefined) {
	const published = load(PUBLISHED);
	const drafts = load(DRAFTS);
	// まだないものと、問題を直したあとのものだけを作る。
	const waiting = questions.filter((question) => {
		const entry = drafts[question.id] ?? published[question.id];
		// 偽の AI の下書きは、本物に作らせるときには無いものとして扱う。
		if (entry?.by === FAKE && flag !== "--fake") return true;
		return entry?.of !== fingerprint(question);
	});
	mkdirSync("drafts", { recursive: true });
	const cost = neurons(MODEL, 500, 400) * waiting.length;
	console.log(`作るもの ${waiting.length}問、多くても約${Math.ceil(cost)} Neurons`);
	if (flag === "--dry-run") return;
	for (const question of waiting) {
		const text = await generate(question, flag);
		drafts[question.id] = { by: flag === "--fake" ? FAKE : MODEL, of: fingerprint(question), text };
		save(DRAFTS, drafts); // 途中で枠が切れても、できた分は残る
		console.log(`${question.id} 下書き`);
	}
}

function approve(id: string | undefined) {
	const drafts = load(DRAFTS);
	const entry = drafts[id ?? ""];
	const question = questions.find((candidate) => candidate.id === id);
	if (!id || !entry || !question) throw new Error("下書きのある問題の ID を1つ指定してください");
	if (entry.by === FAKE) throw new Error("偽の AI の下書きは、公開する側に移せません");
	if (entry.of !== fingerprint(question)) throw new Error("下書きのあとで問題が変わっています");
	save(PUBLISHED, { ...load(PUBLISHED), [id]: entry });
	delete drafts[id];
	save(DRAFTS, drafts);
	console.log(`${id} を公開する側に移しました\n${entry.text}`);
}

if (import.meta.main) {
	const [command, option] = process.argv.slice(2);
	if (command === "draft") await draft(option);
	else if (command === "approve") approve(option);
	else throw new Error("draft か approve を指定してください");
}
