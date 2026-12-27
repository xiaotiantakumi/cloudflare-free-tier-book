import { reasonOf } from "./messages.js";

const form = document.querySelector("#ask");
const answer = document.querySelector("#answer");
const button = form.querySelector("button");

/** 採点が終わった問題だけを、聞ける相手に並べる。 */
export function enableAsk(questions) {
	form.elements.question.replaceChildren(...questions.map(({ id, text }) => new Option(text, id)));
	form.hidden = false;
}

/** だれが書いた文かを、必ず添える。AI の文も人の文も、HTML としては扱わない。 */
export function textBy({ by, text }) {
	return by === "見本"
		? `詳しい解説（見本）: ${text}`
		: `詳しい解説（AI の下書きを人が確認）: ${text}`;
}

async function send() {
	button.disabled = true;
	answer.textContent = "考えています";
	const response = await fetch("/api/ask", {
		method: "POST",
		body: JSON.stringify({
			id: form.elements.question.value,
			text: form.elements.text.value,
			human: new FormData(form).get("cf-turnstile-response"),
		}),
	}).catch(() => undefined);
	const result = (await response?.json().catch(() => undefined)) ?? {};
	if (response?.ok) {
		const tail = result.cut ? "…（長いので、ここで切れました）" : "";
		answer.textContent = `AI の回答（間違うことがあります）: ${result.text}${tail}　今日あと${result.left}回`;
	} else {
		const guide = result.guide ? `。${textBy(result.guide)}` : "";
		answer.textContent = `${reasonOf(result)}${guide}`;
	}
	// 印は1回しか使えない。次の質問のために、新しいものを出してもらう。
	globalThis.turnstile?.reset(form.querySelector(".cf-turnstile"));
}

form.addEventListener("submit", (event) => {
	event.preventDefault();
	void send();
});
