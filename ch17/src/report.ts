import { KINDS } from "./kinds.ts";
import type { Row } from "./judge.ts";
import { CAP } from "./tally.ts";

export const MODEL = "@cf/google/gemma-4-26b-a4b-it";

type Message = { role: "system" | "user"; content: string };
/** 答えの形はモデルによって違うので、両方を受ける。 */
type Answer = { response?: string; choices?: { message: { content: string | null } }[] };
type Input = {
	messages: Message[];
	max_completion_tokens: number;
	chat_template_kwargs: { enable_thinking: boolean };
};
export type Model = { run(model: string, input: Input): Promise<Answer> };

/** コードが作る行。名前は一覧の固定の文で、ほかは数だけ。AI がなくても、これは必ず届く。 */
export const lines = (rows: Row[]) =>
	rows.flatMap((row) =>
		row.today > 0 || row.alert
			? [
					`${row.alert ? "!" : "-"} ${KINDS[row.kind].label}: ${row.today}件${row.today >= CAP ? "以上" : ""}（ふだん ${row.usual}件）`,
				]
			: [],
	);

export function messages(rows: Row[]): Message[] {
	// いつもと違う行だけを渡す。ふつうの行を混ぜると、そこまで「増えた」と書くことがある。
	const odd = lines(rows.filter((row) => row.alert));
	return [
		{
			role: "system",
			content:
				"個人開発のサービスで、きのう、いつもより多かった失敗の件数です。運営者は1人です。先に確かめることと、その理由を、日本語で3行以内、1行60字以内で答えてください。見出しや ** などの記号は使わないでください。原因は件数からは分からないので、「推測」と書いてください。",
		},
		{ role: "user", content: odd.map((line) => line.slice(2)).join("\n") },
	];
}

/** AI の文は提案として扱う。URL と飾りの記号を消し、3行・400字で切る。 */
export const clean = (text: string) =>
	text
		.replaceAll(/[a-z][a-z0-9+.-]*:\/\/\S+|www\.\S+/gi, "[URL]")
		// 前に何も付かない住所（example.com など）は、点を替えて、リンクにならない形にする。
		.replaceAll(/(?<=[a-z0-9])\.(?=[a-z])/gi, "[.]")
		.replaceAll(/[<>`*#]/g, "")
		.split("\n")
		.filter((line) => line.trim())
		.slice(0, 3)
		.join("\n")
		.slice(0, 400)
		.trim();

/** いつもと違う日だけ AI を呼ぶ。失敗したら、数だけを送る。 */
export async function report(day: string, rows: Row[], ai: Model): Promise<string> {
	const calm = !rows.some((row) => row.alert);
	const head = [`${day}（UTC）の点検${calm ? ": いつもの範囲です" : ""}`, ...lines(rows)];
	if (calm) return head.join("\n");
	try {
		const answer = await ai.run(MODEL, {
			messages: messages(rows),
			max_completion_tokens: 300,
			// 考える途中の文も長さに数えられるので、止めておく。
			chat_template_kwargs: { enable_thinking: false },
		});
		const text = answer.response ?? answer.choices?.[0]?.message.content;
		if (text) head.push("", "AI の見立て（提案。確かめてから動く）:", clean(text));
	} catch {
		head.push("", "（AI の要約は作れませんでした）");
	}
	return head.join("\n");
}
