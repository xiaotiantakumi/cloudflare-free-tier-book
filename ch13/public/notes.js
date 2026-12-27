import { reasonOf } from "./messages.js";
import { maybeSignedIn } from "./store.js";

const $ = (selector) => document.querySelector(selector);

async function call(path) {
	$("#message").textContent = "";
	const response = await fetch(path).catch(() => undefined);
	const result = (await response?.json().catch(() => undefined)) ?? {};
	if (response?.ok) return result;
	$("#message").textContent = reasonOf(result);
	return undefined;
}

/** [01.png] の形の行は図に、それ以外の段落は文にする。 */
function render(text, figs) {
	return text.split(/\n{2,}/).map((block, i) => {
		const element = document.createElement(i === 0 ? "h2" : "p");
		const names = block.match(/\[[\w.-]+\]/g);
		if (!names) {
			element.textContent = block;
			return element;
		}
		for (const name of names) {
			const image = new Image();
			image.loading = "lazy";
			image.alt = "";
			image.src = `/api/figures/${figs[name.slice(1, -1)]}`;
			element.append(image);
		}
		return element;
	});
}

async function open(slug) {
	const note = await call(`/api/notes/${slug}`);
	if (note) $("#note").replaceChildren(...render(note.text, note.figs));
}

// ログインしたことがないブラウザなら、Worker に聞かなくても断れる。
if (!maybeSignedIn()) $("#message").textContent = reasonOf({ error: "login_required" });
const result = maybeSignedIn() && (await call("/api/notes"));
if (result) {
	$("#notice").textContent = result.notice ?? "";
	$("#list").replaceChildren(
		...result.notes.map(({ slug, title, read }) => {
			const button = document.createElement("button");
			button.textContent = read ? `${title}（読んだ）` : title;
			button.addEventListener("click", () => void open(slug));
			return button;
		}),
	);
}
