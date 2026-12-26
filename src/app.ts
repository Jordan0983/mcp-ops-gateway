import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type AuditLog } from "./audit.js";
import { type Principal, type TokenRegistry } from "./auth.js";
import { createGuard } from "./gateway.js";
import type { GithubClient } from "./github.js";
import type { Store } from "./store.js";
import { buildServer } from "./tools.js";
import { TRY_PAGE } from "./try-page.js";

export interface AppOptions {
  tokens: TokenRegistry;
  store: Store;
  audit: AuditLog;
  github: GithubClient;
  allowedOrigins: string[];
  now?: () => number;
}

const isLocal = (origin: string) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

function sameHost(origin: string, host: string): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function createApp(opts: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  const guard = createGuard({ store: opts.store, audit: opts.audit, now: opts.now });
  const allowed = (origin: string, host?: string) =>
    opts.allowedOrigins.includes(origin) || isLocal(origin) || (!!host && sameHost(origin, host));

  // Browsers must come from an allowed origin. Non-browser clients send no Origin header and pass through to auth.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!allowed(origin, req.headers.host)) {
        res.status(403).json({ error: "origin not allowed" });
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
    }
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "content-type, accept, authorization, mcp-session-id, mcp-protocol-version, mcp-method, mcp-name",
      );
      res.setHeader("Access-Control-Max-Age", "600");
      res.status(204).end();
      return;
    }
    next();
  });

  app.get("/try", (_req, res) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'");
    res.type("html").send(TRY_PAGE);
  });

  app.get("/health", async (_req, res) => {
    const storeOk = await opts.store.ping();
    res.status(storeOk ? 200 : 503).json({ ok: storeOk });
  });

  app.use(express.json({ limit: "100kb" }));

  const authenticate = (req: Request, res: Response, next: NextFunction) => {
    const principal = opts.tokens.authenticate(req.headers.authorization);
    if (!principal) {
      opts.audit.log({ level: "warn", msg: "authentication failed", path: req.path });
      res.status(401).set("WWW-Authenticate", 'Bearer realm="mcp-ops-gateway"').json({ error: "invalid or missing token" });
      return;
    }
    (req as Request & { principal: Principal }).principal = principal;
    next();
  };

  app.post("/mcp", authenticate, async (req: Request, res: Response) => {
    const principal = (req as Request & { principal: Principal }).principal;
    const server = buildServer({
      principal,
      guard,
      github: opts.github,
      store: opts.store,
      audit: opts.audit,
      now: opts.now,
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      opts.audit.log({ level: "error", msg: "mcp request failed", tokenId: principal.id });
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST, OPTIONS").json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed" },
      id: null,
    });
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  return app;
}
