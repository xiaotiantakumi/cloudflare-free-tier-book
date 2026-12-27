import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// @ts-expect-error TEST_MIGRATIONS は試験のときだけ足す
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
