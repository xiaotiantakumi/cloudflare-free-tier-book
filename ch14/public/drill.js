import { enableAsk, textBy } from "./ask.js";
import { reasonOf } from "./messages.js";
import { loadQuiz, saveMe, saveQuiz } from "./store.js";

const $ = (selector) => document.querySelector(selector);
const BATCH = 10;

async function call(path, body) {
	const response = await fetch(path, { method: "POST", body: JSON.stringify(body) }).catch(
		() => undefined,
	);
	const result = (await response?.json().catch(() => undefined)) ?? {};
	if (response?.ok) return result;
	$("#result").textContent = reasonOf(result);
	return { error: result.error ?? "failed" };
}

/** 問題を並べる。選ぶたびに覚えておき、送るのは最後の1回だけ。 */
function show(quiz) {
	$("#quiz").replaceChildren(
		...quiz.questions.map(({ id, text, choices }) => {
			const item = document.createElement("li");
			item.dataset.id = id;
			item.append(text);
			for (const [choice, label] of choices.entries()) {
				const line = document.createElement("label");
				const radio = document.createElement("input");
				Object.assign(radio, { type: "radio", name: id, checked: quiz.answers[id] === choice });
				radio.addEventListener("change", () => {
					quiz.answers[id] = choice;
					saveQuiz(quiz);
				});
				line.append(radio, label);
				item.append(line);
			}
			return item;
		}),
	);
	$("#grade").hidden = quiz.questions.length === 0;
}

function showResults(quiz, results) {
	for (const { id, correct, answer, explanation, guide } of results) {
		const { choices } = quiz.questions.find((question) => question.id === id);
		const mark = document.createElement("p");
		mark.textContent = `${correct ? "正解" : `不正解。答えは「${choices[answer]}」`}　${explanation}`;
		const item = $(`#quiz li[data-id="${id}"]`);
		item.append(mark);
		if (guide) {
			const more = document.createElement("p");
			more.textContent = textBy(guide);
			item.append(more);
		}
	}
	const right = results.filter(({ correct }) => correct).length;
	$("#result").textContent = `${results.length}問中${right}問正解`;
}

export async function start(me) {
	const units = await (await fetch("/units.json")).json();
	const showLeft = () => {
		$("#left").textContent = me.paid ? "今日は何問でも開けます" : `今日あと${me.left}問`;
	};
	const topics = ["すべて", ...new Set(units.map(({ topic }) => topic))];
	$("#topic").replaceChildren(...topics.map((topic) => new Option(topic)));
	// 絞り込みはブラウザの中でやる。何度変えても通信しない。
	const waiting = () =>
		units.filter(
			({ id, topic }) => !me.opened.includes(id) && ["すべて", topic].includes($("#topic").value),
		);
	const showCount = () => {
		$("#count").textContent = `今日まだ開いていない問題 ${waiting().length}問`;
	};
	$("#topic").addEventListener("change", showCount);
	showLeft();
	showCount();
	$("#drill").hidden = false;

	let quiz = loadQuiz(me.userId);
	if (quiz) show(quiz);

	$("#begin").addEventListener("click", async () => {
		// 採点していない問題があるうちは、次を開かない。開くと、選んだ解答が消える。
		if (!$("#grade").hidden) {
			$("#result").textContent = "先に「まとめて採点」を押してください";
			return;
		}
		const ids = waiting()
			.slice(0, BATCH)
			.map(({ id }) => id);
		if (ids.length === 0) return;
		const { questions, left } = await call("/api/questions/open", { ids });
		if (!questions) return;
		quiz = { userId: me.userId, questions, answers: {} };
		saveQuiz(quiz);
		show(quiz);
		$("#result").textContent = "";
		me.left = left;
		me.opened.push(...questions.map(({ id }) => id));
		saveMe(me);
		showLeft();
		showCount();
	});

	$("#grade").addEventListener("click", async () => {
		if (Object.keys(quiz.answers).length < quiz.questions.length) {
			$("#result").textContent = "まだ選んでいない問題があります";
			return;
		}
		const { results, error } = await call("/api/questions/answer", { answers: quiz.answers });
		// 送れなかった解答は消さない。何度送り直しても、記録は変わらない。
		if (!results && error !== "open_first") {
			$("#result").append("。選んだ解答は残っています");
			return;
		}
		$("#grade").hidden = true;
		if (results) {
			showResults(quiz, results);
			if (me.paid) enableAsk(quiz.questions);
		}
		saveQuiz(null);
	});
}
