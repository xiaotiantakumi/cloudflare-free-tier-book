const list = document.querySelector("#questions");
const samples = await (await fetch("/samples.json")).json();
for (const { question, answer } of samples) {
	const item = document.createElement("li");
	const details = document.createElement("details");
	const summary = document.createElement("summary");
	summary.textContent = question;
	details.append(summary, answer);
	item.append(details);
	list.append(item);
}

const status = document.querySelector("#status");
try {
	const response = await fetch("/api/health");
	if (!response.ok) {
		throw new Error(`status ${response.status}`);
	}
	const { stage } = await response.json();
	status.textContent = `API に接続できました（${stage}）`;
} catch {
	// API が止まっていても、見本の問題は読めるままにする。
	status.textContent = "いまは API に接続できません。見本の問題は読めます";
}
