import { z } from "zod";

export const SCOPES = ["github:read", "admin:audit"] as const;
export type Scope = (typeof SCOPES)[number];

const tokenSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{2,32}$/),
  token: z.string().min(24, "tokens must be at least 24 characters"),
  scopes: z.array(z.enum(SCOPES)).min(1),
  ratePerMinute: z.number().int().min(1).max(10_000).default(30),
  dailyBudget: z.number().int().min(1).max(1_000_000).default(200),
});

export type TokenConfig = z.infer<typeof tokenSchema>;

export interface Config {
  port: number;
  redisUrl?: string;
  allowedOrigins: string[];
  githubToken?: string;
  githubAllowedOwners: string[];
  tokens: TokenConfig[];
}

/** Parses environment variables. Throws a readable error if anything is wrong, so a bad deploy fails at boot. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  let rawTokens: unknown;
  try {
    rawTokens = JSON.parse(env.GATEWAY_TOKENS ?? "[]");
  } catch {
    throw new Error("GATEWAY_TOKENS is not valid JSON");
  }
  const tokens = z.array(tokenSchema).min(1, "GATEWAY_TOKENS needs at least one token").parse(rawTokens);

  const ids = new Set(tokens.map((t) => t.id));
  if (ids.size !== tokens.length) throw new Error("GATEWAY_TOKENS has duplicate ids");
  const secrets = new Set(tokens.map((t) => t.token));
  if (secrets.size !== tokens.length) throw new Error("GATEWAY_TOKENS has duplicate token values");

  const list = (v?: string) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  return {
    port: Number(env.PORT ?? 8788),
    redisUrl: env.REDIS_URL || undefined,
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    githubToken: env.GITHUB_TOKEN || undefined,
    githubAllowedOwners: list(env.GITHUB_ALLOWED_OWNERS ?? "Jordan0983,tensorpass,modelcontextprotocol"),
    tokens,
  };
}
