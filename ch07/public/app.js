import { start } from "./drill.js";
import { dropHint, forget, forgetMe, loadMe, maybeSignedIn, saveMe } from "./store.js";

const status = document.querySelector("#status");
const OFFLINE = "いまは API に接続できません。見本の問題は読めます";
// 運営者が利用を止めた人と、退会が済んだ人に出す。
const STOPPED = "このアカウントは、いま使えません。心当たりがなければ、お問い合わせください";

document.querySelector("#logout").addEventListener("submit", forget);
// ログアウトしないまま、別の人がログインすることもある。前の人の状態を出さないように、聞き直す。
document.querySelector('a[href="/auth/login"]').addEventListener("click", forgetMe);
// 契約の管理画面でカードを直すと、権利が変わる。戻ってきたときに聞き直す。
document.querySelector('form[action="/api/billing/portal"]').addEventListener("submit", forgetMe);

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

/** 自分の状態を返す。覚えていれば通信しない。ログインしていなければ null。 */
async function whoAmI() {
	if (!maybeSignedIn()) return null;
	const saved = loadMe();
	if (saved) return saved;
	const response = await fetch("/api/me");
	if (response.status === 401) {
		dropHint();
		return null;
	}
	if (!response.ok) throw new Error(response.status === 403 ? STOPPED : OFFLINE);
	const me = await response.json();
	saveMe(me);
	return me;
}

try {
	const me = await whoAmI();
	if (me) {
		status.textContent = `ログイン中: ${me.userId}（${me.paid ? "有料会員" : "無料会員"}）`;
		await start(me);
	} else {
		// ログインの戻りで失敗すると、/?login=failed に戻ってくる。
		const failed = new URLSearchParams(location.search).get("login") === "failed";
		status.textContent = failed
			? "ログインできませんでした。もう一度「ログイン」を押してください"
			: "ログインしていません";
	}
} catch (error) {
	// API が止まっていても、見本の問題は読めるままにする。
	status.textContent = error.message === STOPPED ? STOPPED : OFFLINE;
}
