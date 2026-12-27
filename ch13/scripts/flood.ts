// 手元のアプリだけに、同じ要求を100回ずつ送る。宛先は固定。公開した住所には向けない。
export {};

const APP = "http://localhost:5173";
const TIMES = 100;

type Call = [method: string, path: string, headers?: Record<string, string>, body?: string];

const send = ([method, path, headers = {}, body]: Call) =>
	fetch(APP + path, { method, headers: { Origin: APP, ...headers }, body, redirect: "manual" });

/** 偽の WorkOS でログインし、Cookie を受け取る。 */
async function login(): Promise<string> {
	const jar = new Map<string, string>();
	const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
	let url = `${APP}/auth/login`;
	for (let hop = 0; hop < 3; hop++) {
		const response = await fetch(url, { headers: { Cookie: cookie() }, redirect: "manual" });
		for (const line of response.headers.getSetCookie()) {
			const [name = "", value = ""] = line.split(";")[0]!.split("=");
			jar.set(name, value);
		}
		url = response.headers.get("Location")!;
	}
	return cookie();
}

async function flood(label: string, call: Call): Promise<void> {
	const statuses = new Set<number>();
	for (let i = 0; i < TIMES; i++) statuses.add((await send(call)).status);
	console.log(`${label}: ${TIMES}回 -> ${[...statuses].join(", ")}`);
}

const Cookie = await login();
const ids = Array.from({ length: 10 }, (_, i) => `q${String(i + 1).padStart(2, "0")}`);
await send(["POST", "/api/questions/open", { Cookie }, JSON.stringify({ ids })]);

await flood("ない住所", ["GET", "/wp-login.php"]);
await flood("robots.txt", ["GET", "/robots.txt"]);
await flood("未ログインの確認", ["GET", "/api/me"]);
await flood("未ログインで開く", ["POST", "/api/questions/open", {}, '{"ids":["q01"]}']);
await flood("印のない支払い", ["POST", "/api/billing/checkout"]);
await flood("署名のない通知", ["POST", "/api/stripe/webhook", {}, "{}"]);
await flood("ログインした人の、ない問題", [
	"POST",
	"/api/questions/open",
	{ Cookie },
	'{"ids":["x1"]}',
]);
await flood("ログインした人の確認", ["GET", "/api/me?signed_in", { Cookie }]);
await flood("ログインした人の11問目", [
	"POST",
	"/api/questions/open",
	{ Cookie },
	'{"ids":["q11"]}',
]);
