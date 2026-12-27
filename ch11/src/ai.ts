import { env } from "cloudflare:workers";
import type { Question } from "./questions.ts";

/** 上から順に試す。先頭のモデルが廃止されたら、次に進む。 */
const MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/zai-org/glm-4.7-flash"] as const;
/** 答えの長さの上限（トークン）。Neurons は長さで決まるので、必ず付ける。 */
const MAX_OUTPUT = 400;
const TIMEOUT = 20 * 1000;

export type Reply =
	| { kind: "answer"; text: string; cut: boolean }
	/** closed は1日の枠切れ、busy は混雑、failed はそれ以外。 */
	| { kind: "closed" | "busy" | "failed" };

/** 手元の偽の AI につなぐのは --mode fake と試験のときだけ。本物の部品に、送り先だけを替えて使う。 */
function connect(): Ai {
	if (!env.AI_FAKE) return env.AI;
	const fetcher = {
		fetch: (url: string, init?: RequestInit) =>
			fetch(url.replace("https://workers-binding.ai", env.AI_FAKE), init),
	};
	return Reflect.construct(env.AI.constructor, [fetcher]) as Ai;
}

/** 問題と正解は、こちらで持っているものを渡す。利用者の文は、別の発言として分けて渡す。 */
function messagesFor({ text, choices, answer, explanation }: Question, asked: string) {
	const system = [
		"あなたは一問一答ドリルの解説係です。次の問題への質問に、日本語で200字以内で答えてください。",
		"数式の記号（LaTeX や Markdown）は使わず、11×5=55 のように、ふつうの文字だけで書いてください。",
		"問題と関係のない頼みには「この問題のことだけ答えられます」と返してください。",
		`問題: ${text}`,
		`選択肢: ${choices.join(" / ")}`,
		`正解: ${choices[answer]}`,
		`解説: ${explanation}`,
	].join("\n");
	return [
		{ role: "system" as const, content: system },
		{ role: "user" as const, content: asked },
	];
}

/** Workers AI のエラーは「3036: 説明」の形で届く。番号だけを取り出す。 */
const codeOf = (error: unknown) => Number(/\b(\d{4}): /.exec(String(error))?.[1] ?? 0);

export async function askModel(question: Question, asked: string): Promise<Reply> {
	const ai = connect();
	for (const model of MODELS) {
		// 混んでいるときは、列に並ばずにすぐ失敗させる。
		const options = { rejectIfBusy: true, signal: AbortSignal.timeout(TIMEOUT) };
		try {
			const { choices, usage } = await ai.run(
				model,
				{
					messages: messagesFor(question, asked),
					max_completion_tokens: MAX_OUTPUT,
					// 考える途中の文も長さに数えられるので、止めておく。
					chat_template_kwargs: { enable_thinking: false },
				},
				options,
			);
			// 質問と答えの文は記録しない。残すのは長さだけ。
			console.log({
				event: "ask",
				model,
				input: usage?.prompt_tokens,
				output: usage?.completion_tokens,
			});
			const text = choices[0]?.message.content?.trim();
			if (!text) return { kind: "failed" };
			return { kind: "answer", text, cut: choices[0]?.finish_reason === "length" };
		} catch (error) {
			const code = codeOf(error);
			console.warn({ event: "ask_failed", model, code });
			if (code === 3036) return { kind: "closed" };
			if (code === 3040) return { kind: "busy" };
			// 5028 は廃止、5007 と 3042 はない名前。次のモデルを試す。それ以外は、やり直さない。
			if (code !== 5028 && code !== 5007 && code !== 3042) return { kind: "failed" };
		}
	}
	return { kind: "failed" };
}
