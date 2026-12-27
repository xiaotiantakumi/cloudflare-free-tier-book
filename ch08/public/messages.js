const MESSAGES = {
	daily_limit: "今日の10問は終わりました。日本時間の午前0時に、また10問開けます",
	login_required: "ログインし直してください",
	open_first: "この問題は、開いてから日がたっています。新しく始めてください",
	paid_only: "有料会員になると使えます",
	account_unavailable: "このアカウントは、いま使えません。心当たりがなければ、お問い合わせください",
};

/** API の断りの理由を、読める文に直す。 */
export function reasonOf({ error, until } = {}) {
	if (error === "closed_until") {
		const time = new Date(until).toLocaleTimeString("ja-JP", {
			hour: "numeric",
			minute: "2-digit",
		});
		return `今日使える分を使い切りました。${time}から、また使えます`;
	}
	return MESSAGES[error] ?? "うまくいきませんでした。少し待ってからやり直してください";
}
