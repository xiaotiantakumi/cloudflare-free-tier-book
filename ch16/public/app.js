const $ = (selector) => document.querySelector(selector);
const KEY = "last-today";

/** 次の UTC 0時。429 の応答には本文が期待できないので、画面の側でも計算する。 */
function nextReset() {
	const day = 24 * 60 * 60 * 1000;
	return new Date((Math.floor(Date.now() / day) + 1) * day).toISOString();
}

const clock = (iso) =>
	new Date(iso).toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });

function showSaved(reason) {
	const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
	$("#status").textContent = reason;
	if (saved) {
		const at = new Date(saved.at).toLocaleString("ja-JP");
		$("#question").textContent = `前に読んだ内容（${at}）: ${saved.question}`;
	}
}

async function load() {
	const response = await fetch("/api/today").catch(() => undefined);
	// Worker の枠が尽きたときの 429 は、JSON ではないかもしれない。
	const body = (await response?.json().catch(() => undefined)) ?? {};
	if (response?.ok && body.question) {
		localStorage.setItem(KEY, JSON.stringify({ question: body.question, at: Date.now() }));
		$("#status").textContent = "今日の問題";
		$("#question").textContent = body.question;
	} else if (response?.status === 429 || body.error === "closed_until") {
		const time = clock(body.until ?? nextReset());
		showSaved(`今日の受付は終わりました。${time}に再開します`);
	} else {
		showSaved("いま、つながりません。少し待ってから開き直してください");
	}
}

await load();
