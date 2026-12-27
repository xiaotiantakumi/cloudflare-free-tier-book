/** 枠が尽きた日の画面を、手元で作り出す。公式の説明に基づく再現で、本物の応答ではない。
 *  node tools/closed-server.ts [port]
 *  /open で通常、/close で /api/ が 429 になる。
 */
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";

let closed = false;
const TYPES: Record<string, string> = { "/index.html": "text/html", "/app.js": "text/javascript" };

async function handle(request: IncomingMessage, response: ServerResponse) {
	const path = request.url === "/" ? "/index.html" : (request.url ?? "");
	if (path === "/open" || path === "/close") {
		closed = path === "/close";
		response.end(closed ? "closed\n" : "open\n");
	} else if (path.startsWith("/api/")) {
		if (closed) response.writeHead(429).end("error code: 1027");
		else response.end(JSON.stringify({ question: "D1 の枠が戻るのは、日本時間の何時ですか" }));
	} else if (path in TYPES) {
		response.writeHead(200, { "Content-Type": `${TYPES[path]}; charset=utf-8` });
		response.end(await readFile(join(import.meta.dirname, "../public", path)));
	} else {
		response.writeHead(404).end();
	}
}

createServer((request, response) => void handle(request, response)).listen(
	Number(process.argv[2] ?? 8791),
	"127.0.0.1",
);
