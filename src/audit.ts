import type { Store } from "./store.js";

export type Decision =
  | "ok"
  | "error"
  | "denied_scope"
  | "denied_rate"
  | "denied_budget"
  | "denied_storage";

export interface AuditEntry {
  ts: string;
  tokenId: string;
  tool: string;
  args: string;
  decision: Decision;
  ms: number;
  units: number;
  error?: string;
}

const SECRET_KEY = /token|secret|password|authorization|api[-_]?key/i;

/** A short, safe description of the arguments: secret-looking keys are masked and the text is capped. */
export function summarizeArgs(args: unknown, max = 300): string {
  const text = JSON.stringify(args ?? {}, (k, v) => (SECRET_KEY.test(k) ? "[redacted]" : v)) ?? "{}";
  return text.length > max ? text.slice(0, max) + "..." : text;
}

export const AUDIT_KEY = "audit";

export class AuditLog {
  constructor(
    private store: Store,
    private out: (line: string) => void = (line) => console.log(line),
    private max = 1000,
  ) {}

  /** Writes to stdout (always) and to the store. A store failure never breaks the request. */
  async record(entry: AuditEntry): Promise<void> {
    const line = JSON.stringify(entry);
    this.out(line);
    try {
      await this.store.pushLog(AUDIT_KEY, line, this.max);
    } catch {
      this.out(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "audit store write failed" }));
    }
  }

  log(line: object): void {
    this.out(JSON.stringify({ ts: new Date().toISOString(), ...line }));
  }

  async tail(n: number): Promise<AuditEntry[]> {
    const rows = await this.store.tailLog(AUDIT_KEY, n);
    return rows.map((r) => JSON.parse(r) as AuditEntry);
  }
}
