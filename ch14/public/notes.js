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

const addressOf = (name) => `/api/figures/${name}`;

/** 会員向けの動画。押されるまで読み込まず、同じ名前の画像を表紙にする。 */
function movie(file, figs) {
	const video = document.createElement("video");
	video.src = addressOf(figs[file]);
	video.poster = addressOf(figs[file.replace(".mp4", ".webp")]);
	video.preload = "none";
	video.controls = true;
	video.playsInline = true;
	video.width = 640;
	video.height = 360;
	return video;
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
			if (name.endsWith(".mp4]")) {
				element.append(movie(name.slice(1, -1), figs));
				continue;
			}
			const image = new Image();
			image.loading = "lazy";
			image.alt = "";
			image.src = addressOf(figs[name.slice(1, -1)]);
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
