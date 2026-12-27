import { start } from "./drill.js";

// 見本は静的ファイルなので、API より先に出す。
const samples = await (await fetch("/samples.json")).json();
for (const { question, answer } of samples) {
	const item = document.createElement("li");
	const details = document.createElement("details");
	const summary = document.createElement("summary");
	summary.textContent = question;
	details.append(summary, answer);
	item.append(details);
	document.querySelector("#samples").append(item);
}

const status = document.querySelector("#status");
const OFFLINE = "いまは API に接続できません。見本の問題は読めます";
try {
	const response = await fetch("/api/me");
	if (response.ok) {
		const { userId, paid } = await response.json();
		status.textContent = `ログイン中: ${userId}（${paid ? "有料会員" : "無料会員"}）`;
		await start(paid);
	} else if (response.status === 401) {
		// ログインの戻りで失敗すると、/?login=failed に戻ってくる。
		const failed = new URLSearchParams(location.search).get("login") === "failed";
		status.textContent = failed
			? "ログインできませんでした。もう一度「ログイン」を押してください"
			: "ログインしていません";
	} else if (response.status === 403) {
		// 運営者が利用を止めた人と、退会が済んだ人。
		status.textContent =
			"このアカウントは、いま使えません。心当たりがなければ、お問い合わせください";
	} else if (response.status === 503) {
		status.textContent = "混み合っています。少し待ってから開き直してください";
	} else {
		status.textContent = OFFLINE;
	}
} catch {
	// API が止まっていても、見本の問題は読めるままにする。
	status.textContent = OFFLINE;
}
