import { forgetMe } from "./store.js";

// このページに戻ってきたことは、払った証拠にならない。Worker に1回だけ確かめてもらう。
const status = document.querySelector("#status");
const again = document.querySelector("#again");
forgetMe();

async function check() {
	status.textContent = "確認しています";
	again.hidden = true;
	const response = await fetch("/api/billing/refresh", { method: "POST" }).catch(() => null);
	const paid = response?.ok === true && (await response.json()).paid;
	status.textContent = paid
		? "有料会員になりました"
		: "まだ確認できません。少し待ってから、下のボタンで確かめてください";
	again.hidden = paid;
}

again.addEventListener("click", () => void check());
await check();
