// 偽の発行者を http://localhost:8799 で動かす。cf dev --mode fake と組で使う。
import { createServer } from "node:http";
import { createFakeWorkos } from "./workos.ts";

const origin = "http://localhost:8799";
const handle = await createFakeWorkos({
	origin,
	clientId: "client_fake_drill",
	apiKey: "fake_api_key",
	redirectUri: "http://localhost:5173/auth/callback",
});

createServer(async (incoming, outgoing) => {
	const chunks: Buffer[] = [];
	for await (const chunk of incoming) chunks.push(chunk);
	const response = await handle(
		new Request(origin + incoming.url, {
			method: incoming.method,
			headers: incoming.headers as Record<string, string>,
			body: chunks.length ? Buffer.concat(chunks) : undefined,
		}),
	);
	outgoing.writeHead(response.status, Object.fromEntries(response.headers));
	outgoing.end(Buffer.from(await response.arrayBuffer()));
}).listen(8799, "127.0.0.1", () => console.log(`fake WorkOS: ${origin}`));
