// JWT の検証と Cookie の復号に、CPU を1回あたり何ミリ秒使うかを Node.js で測る。
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { seal, unseal } from "../src/auth/seal.ts";

const { privateKey, publicKey } = await generateKeyPair("RS256");
const keys = createLocalJWKSet({
	keys: [{ ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" }],
});
const token = await new SignJWT({ client_id: "c", sid: "s" })
	.setProtectedHeader({ alg: "RS256", kid: "k" })
	.setIssuer("i")
	.setSubject("u")
	.setIssuedAt()
	.setExpirationTime("1h")
	.sign(privateKey);
const secret = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i))).replace(
	"=",
	"",
);
const sealed = await seal("x".repeat(64), "rt", secret);

async function measure(name: string, times: number, run: () => Promise<unknown>) {
	const before = process.cpuUsage();
	for (let i = 0; i < times; i++) await run();
	const { user, system } = process.cpuUsage(before);
	console.log(`${name}: ${((user + system) / 1000 / times).toFixed(3)} ms/回（${times}回の平均）`);
}

const verify = () => jwtVerify(token, keys, { algorithms: ["RS256"], issuer: "i" });
await measure("JWT の検証（最初の1回）", 1, verify);
await measure("JWT の検証", 5000, verify);
await measure("更新用トークンの復号", 5000, () => unseal(sealed, "rt", secret));
await measure("更新用トークンの暗号化", 5000, () => seal("x".repeat(64), "rt", secret));
