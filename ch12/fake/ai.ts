// 手元の試験で使う、Workers AI の代わり。賢くはない。応答とエラーの形だけをまねる。
type Mode = "ok" | "long" | "empty" | "daily" | "busy" | "gone" | "missing" | "broken";
type Body = { inputs: { messages: { role: string; content: string }[] }; options: unknown };

/** 公式の一覧にある番号と、HTTP の状態。 */
const ERRORS: Partial<Record<Mode, [code: number, status: number, description: string]>> = {
	daily: [3036, 429, "You have used up your daily free allocation of 10,000 neurons"],
	busy: [3040, 429, "Capacity temporarily exceeded, please try again."],
	gone: [5028, 410, "This model has been deprecated"],
	missing: [5007, 400, "No such model"],
	broken: [5000, 500, "fake outage"],
};

export function createFakeAi() {
	let mode: Mode = "ok";
	let text: string | undefined;
	let calls: { model: string; body: Body }[] = [];

	return async (request: Request): Promise<Response> => {
		const { pathname } = new URL(request.url);
		if (pathname === "/__fake/set") {
			({ mode = "ok", text } = (await request.json()) as { mode?: Mode; text?: string });
			calls = [];
			return Response.json({});
		}
		if (pathname === "/__fake/stats") return Response.json({ calls });
		if (pathname !== "/run") return new Response(null, { status: 404 });

		const model = request.headers.get("cf-consn-model-id") ?? "";
		const body = (await request.json()) as Body;
		calls.push({ model, body });
		// 廃止されたり、名前がなくなったりしたのは、先頭のモデルだけということにする。
		const onlyFirst = mode === "gone" || mode === "missing";
		const error = onlyFirst && !model.includes("gemma") ? undefined : ERRORS[mode];
		if (error) {
			const [internalCode, status, description] = error;
			return Response.json({ internalCode, description, name: "AiError" }, { status });
		}
		const asked = body.inputs.messages.at(-1)?.content ?? "";
		const content = mode === "empty" ? "" : (text ?? `（偽の AI）「${asked}」への答えです。`);
		return Response.json({
			object: "chat.completion",
			model,
			choices: [
				{
					index: 0,
					message: { role: "assistant", content, refusal: null },
					finish_reason: mode === "long" ? "length" : "stop",
				},
			],
			usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 },
		});
	};
}
