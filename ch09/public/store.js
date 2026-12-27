// ブラウザに覚えさせておくもの。消えても、答えの記録と残りの数は D1 にある。
const FRESH = 10 * 60 * 1000;

function read(storage, key) {
	try {
		return JSON.parse(storage.getItem(key));
	} catch {
		return null;
	}
}

/** 自分の状態（残りの数など）。10分たつか、タブを閉じたら聞き直す。 */
export function loadMe() {
	const saved = read(sessionStorage, "me");
	return saved && Date.now() - saved.at < FRESH ? saved.me : null;
}
export function saveMe(me) {
	sessionStorage.setItem("me", JSON.stringify({ at: Date.now(), me }));
}

/** 解いている途中の問題と解答。採点が済むまで、タブを閉じても残す。別の人が開いたものは返さない。 */
export function loadQuiz(userId) {
	const quiz = read(localStorage, "quiz");
	return quiz?.userId === userId ? quiz : null;
}
export function saveQuiz(quiz) {
	if (quiz) localStorage.setItem("quiz", JSON.stringify(quiz));
	else localStorage.removeItem("quiz");
}

/** 支払いの前後と、ログインを押したときに呼ぶ。状態だけを聞き直し、解きかけの問題は残す。 */
export function forgetMe() {
	sessionStorage.removeItem("me");
}

/** ログアウトのときに呼ぶ。次の人に、前の人の状態と解答を見せない。 */
export function forget() {
	forgetMe();
	localStorage.removeItem("quiz");
}

/** ログインしたことがあるブラウザか。目印がなければ、API に聞かなくても未ログインと分かる。 */
export const maybeSignedIn = () => document.cookie.split("; ").includes("signed_in=1");
export function dropHint() {
	document.cookie = "signed_in=; Path=/; Max-Age=0; Secure; SameSite=Lax";
}
