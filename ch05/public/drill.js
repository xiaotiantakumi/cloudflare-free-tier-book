const $ = (selector) => document.querySelector(selector);

const MESSAGES = {
	daily_limit: "今日の10問は終わりました。日本時間の午前0時に、また10問開けます",
	login_required: "ログインし直してください",
};

async function call(path, body) {
	const response = await fetch(path, {
		...(body && { method: "POST", body: JSON.stringify(body) }),
	});
	const result = await response.json().catch(() => ({}));
	if (response.ok) return result;
	$("#result").textContent =
		MESSAGES[result.error] ?? "うまくいきませんでした。少し待ってからやり直してください";
	return undefined;
}

function button(label, onClick) {
	const element = document.createElement("button");
	element.textContent = label;
	element.addEventListener("click", onClick);
	return element;
}

const showLeft = (left) => {
	$("#left").textContent = left === null ? "今日は何問でも開けます" : `今日あと${left}問`;
};

async function open(id) {
	$("#result").textContent = "";
	const question = await call(`/api/questions/${id}/open`, {});
	if (!question) return;
	showLeft(question.left);
	$("#text").textContent = question.text;
	$("#choices").replaceChildren(
		...question.choices.map((label, choice) =>
			button(label, async () => {
				const result = await call(`/api/questions/${id}/answer`, { choice });
				if (!result) return;
				const mark = result.correct
					? "正解"
					: `不正解。答えは「${question.choices[result.answer]}」`;
				$("#result").textContent = `${mark}　${result.explanation}`;
			}),
		),
	);
}

export async function start(paid) {
	const result = await call("/api/questions");
	if (!result) return;
	showLeft(result.left);
	const { progress = [] } = (paid && (await call("/api/progress"))) || {};
	const done = new Map(progress.map((row) => [row.id, ` 正解${row.correct}/${row.answered}`]));
	$("#list").replaceChildren(
		...result.questions.map(({ id, topic }) =>
			button(`${topic} ${id}${done.get(id) ?? ""}`, () => open(id)),
		),
	);
}
