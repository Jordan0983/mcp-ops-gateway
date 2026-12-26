import { createHash, timingSafeEqual } from "node:crypto";
import type { Scope, TokenConfig } from "./config.js";

export interface Principal {
  id: string;
  scopes: Scope[];
  ratePerMinute: number;
  dailyBudget: number;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/** Keeps only hashes of the configured tokens in memory and compares them in constant time. */
export class TokenRegistry {
  private entries: { digest: Buffer; principal: Principal }[];

  constructor(tokens: TokenConfig[]) {
    this.entries = tokens.map((t) => ({
      digest: sha256(t.token),
      principal: {
        id: t.id,
        scopes: t.scopes,
        ratePerMinute: t.ratePerMinute,
        dailyBudget: t.dailyBudget,
      },
    }));
  }

  authenticate(authorizationHeader: string | undefined): Principal | null {
    const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader ?? "");
    if (!match) return null;
    const presented = sha256(match[1]);
    let found: Principal | null = null;
    // No early exit: every entry is compared, so timing does not reveal which token matched.
    for (const e of this.entries) {
      if (timingSafeEqual(e.digest, presented)) found = e.principal;
    }
    return found;
  }
}
