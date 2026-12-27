import { embedUrl } from "./youtube.js";

// 表紙が押されるまで、YouTube には1度もつながない。
for (const box of document.querySelectorAll("[data-youtube]")) {
	const button = box.querySelector("button");
	button.addEventListener("click", () => {
		const player = document.createElement("iframe");
		player.src = embedUrl(box.dataset.youtube);
		player.title = button.textContent.trim();
		player.width = "640";
		player.height = "360";
		player.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
		// このサイトは、参照元をよそへ送らない（_headers）。YouTube は求めるので、ここだけ送る。
		player.referrerPolicy = "strict-origin-when-cross-origin";
		box.replaceChildren(player);
	});
}
