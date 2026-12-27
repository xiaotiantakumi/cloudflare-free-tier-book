// Turnstile の確認が終わるまで、支払いのボタンを押せないようにする。
const form = document.querySelector("#checkout");
const button = form.querySelector("button");

globalThis.onHuman = () => {
	button.disabled = false;
};
globalThis.onHumanExpired = () => {
	button.disabled = true;
};

const askButton = document.querySelector("#ask button");
globalThis.onAskHuman = () => {
	askButton.disabled = false;
};
globalThis.onAskHumanExpired = () => {
	askButton.disabled = true;
};

// 印は1回しか使えない。2度押しで、使用済みの印をもう一度送らないようにする。
form.addEventListener("submit", () => {
	button.disabled = true;
});
// 支払い画面から「戻る」で帰ると、使用済みの印が残っている。開き直して新しくする。
addEventListener("pageshow", (event) => {
	if (event.persisted) location.reload();
});
