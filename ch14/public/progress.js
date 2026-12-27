import { reasonOf } from "./messages.js";

const $ = (selector) => document.querySelector(selector);
const rate = ({ answered, correct }) =>
	answered
		? `${correct}/${answered}（${Math.round((correct / answered) * 100)}%）`
		: "まだありません";
const MARKS = new Map([
	[1, "正解"],
	[0, "不正解"],
	[null, "未解答"],
]);

function item(text) {
	const element = document.createElement("li");
	element.textContent = text;
	return element;
}

/** 続きの目印は、前の答えに付いてきたものをそのまま返す。 */
async function load(before) {
	const query = before ? `?before=${encodeURIComponent(before)}` : "";
	const response = await fetch(`/api/progress${query}`).catch(() => undefined);
	const result = (await response?.json().catch(() => undefined)) ?? {};
	if (!response?.ok) {
		$("#status").textContent = reasonOf(result);
		return;
	}
	if (result.topics) {
		const sum = (key) => result.topics.reduce((total, row) => total + row[key], 0);
		const mine = { answered: sum("answered"), correct: sum("correct") };
		$("#status").textContent =
			`正解 ${rate(mine)}　会員全体 ${rate(result.everyone ?? { answered: 0 })}`;
		$("#topics").replaceChildren(...result.topics.map((row) => item(`${row.topic} ${rate(row)}`)));
	}
	$("#history").append(
		...result.history.map(({ day, id, correct }) => item(`${day} ${id} ${MARKS.get(correct)}`)),
	);
	$("#more").hidden = !result.next;
	$("#more").onclick = () => void load(result.next);
}

await load();
