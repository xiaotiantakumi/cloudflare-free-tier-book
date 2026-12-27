// このページに戻ってきたことは、払った証拠にならない。権利は /api/me に聞く。
const status = document.querySelector("#status");
let paid = false;
for (const wait of [0, 1000, 2000, 4000, 8000]) {
	await new Promise((resolve) => {
		setTimeout(resolve, wait);
	});
	// 通信の失敗は「まだ分からない」として、次の回で聞き直す。
	const response = await fetch("/api/me").catch(() => null);
	paid = response?.ok === true && (await response.json()).paid;
	if (paid) break;
}
status.textContent = paid
	? "有料会員になりました"
	: "確認に時間がかかっています。数分後にトップを開き直してください";
