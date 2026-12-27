const MESSAGES = {
	daily_limit: "今日の10問は終わりました。日本時間の午前0時に、また10問開けます",
	login_required: "ログインし直してください",
	open_first: "この問題は、開いてから日がたっています。新しく始めてください",
	paid_only: "有料会員になると使えます",
	account_unavailable: "このアカウントは、いま使えません。心当たりがなければ、お問い合わせください",
	human_check_failed: "人の操作かを確かめられませんでした。もう一度押してください",
	bad_question: "質問は200字までで書いてください",
	ai_busy: "いま AI が混んでいます。回数は減っていません。少し待ってからどうぞ",
};
/** 枠が戻る時刻を添えて伝えるもの。 */
const UNTIL = {
	closed_until: "今日使える分を使い切りました",
	ai_closed: "今日の AI の分は終わりました",
	ask_limit: "AI に聞けるのは1日10回までです",
};

/** API の断りの理由を、読める文に直す。 */
export function reasonOf({ error, until } = {}) {
	if (UNTIL[error]) {
		const time = new Date(until).toLocaleTimeString("ja-JP", {
			hour: "numeric",
			minute: "2-digit",
		});
		return `${UNTIL[error]}。${time}から、また使えます`;
	}
	return MESSAGES[error] ?? "うまくいきませんでした。少し待ってからやり直してください";
}
