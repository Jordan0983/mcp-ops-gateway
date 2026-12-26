import { createApp } from "./app.js";
import { AuditLog } from "./audit.js";
import { TokenRegistry } from "./auth.js";
import { loadConfig } from "./config.js";
import { createGithubClient } from "./github.js";
import { MemoryStore, RedisStore, type Store } from "./store.js";

const config = loadConfig();

let store: Store;
if (config.redisUrl) {
  store = new RedisStore(config.redisUrl);
} else {
  console.warn(
    "REDIS_URL is not set. Using in-memory storage: limits and the audit log reset on restart and are not shared across instances. Not for production.",
  );
  store = new MemoryStore();
}

const audit = new AuditLog(store);
const github = createGithubClient({ token: config.githubToken, allowedOwners: config.githubAllowedOwners });
const app = createApp({
  tokens: new TokenRegistry(config.tokens),
  store,
  audit,
  github,
  allowedOrigins: config.allowedOrigins,
});

const server = app.listen(config.port, () => {
  console.log(
    `mcp-ops-gateway on :${config.port} (${config.redisUrl ? "redis" : "memory"} store, ${config.tokens.length} tokens)`,
  );
});

const shutdown = async () => {
  server.close();
  await store.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
