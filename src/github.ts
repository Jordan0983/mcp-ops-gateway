import { SafeError } from "./gateway.js";

/** Messages are written for the caller, so they are safe to return. */
export class GithubError extends SafeError {}

export interface GithubClientOptions {
  fetch?: typeof fetch;
  token?: string;
  allowedOwners: string[];
  baseUrl?: string;
  timeoutMs?: number;
}

const REPO = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const MAX_BODY = 500_000;

/** Rejects anything that is not exactly owner/name for an owner on the allow list. */
export function parseRepo(repo: string, allowedOwners: string[]): { owner: string; name: string } {
  const m = REPO.exec(repo);
  if (!m || m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") {
    throw new GithubError("repo must look like owner/name");
  }
  const owner = allowedOwners.find((o) => o.toLowerCase() === m[1].toLowerCase());
  if (!owner) {
    throw new GithubError(`owner "${m[1]}" is not on this gateway's allow list`);
  }
  return { owner, name: m[2] };
}

/** Search text may not smuggle in qualifiers that would widen the search beyond the allowed repo. */
export function checkSearchText(q: string): string {
  const text = q.trim();
  if (!text) throw new GithubError("query must not be empty");
  if (/\b(repo|org|user|owner|in|is|author|assignee|mentions):/i.test(text)) {
    throw new GithubError("search qualifiers are not allowed in the query text");
  }
  return text;
}

export function createGithubClient(opts: GithubClientOptions) {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl ?? "https://api.github.com";

  async function get(path: string, params: Record<string, string | number> = {}): Promise<any> {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000);
    try {
      const res = await doFetch(url, {
        signal: ctrl.signal,
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "mcp-ops-gateway",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        },
      });
      const text = await res.text();
      if (text.length > MAX_BODY) throw new GithubError("GitHub response too large");
      if (res.status === 404) throw new GithubError("not found (or not public)");
      if (res.status === 403 || res.status === 429) throw new GithubError("GitHub rate limit reached, try again later");
      if (!res.ok) throw new GithubError(`GitHub returned status ${res.status}`);
      return JSON.parse(text);
    } catch (err) {
      if (err instanceof GithubError) throw err;
      if ((err as Error).name === "AbortError") throw new GithubError("GitHub did not answer in time");
      throw new GithubError("could not reach GitHub");
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async getRepo(repo: string) {
      const { owner, name } = parseRepo(repo, opts.allowedOwners);
      const r = await get(`/repos/${owner}/${name}`);
      return {
        full_name: r.full_name,
        description: r.description,
        stars: r.stargazers_count,
        open_issues: r.open_issues_count,
        default_branch: r.default_branch,
        pushed_at: r.pushed_at,
        license: r.license?.spdx_id ?? null,
        archived: r.archived,
      };
    },

    async searchIssues(repo: string, query: string, state: "open" | "closed" | "all", limit: number) {
      const { owner, name } = parseRepo(repo, opts.allowedOwners);
      const text = checkSearchText(query);
      const stateQ = state === "all" ? "" : ` state:${state}`;
      const r = await get("/search/issues", {
        q: `repo:${owner}/${name} is:issue${stateQ} ${text}`,
        per_page: limit,
      });
      return {
        total: r.total_count,
        issues: (r.items ?? []).slice(0, limit).map((i: any) => ({
          number: i.number,
          title: i.title,
          state: i.state,
          comments: i.comments,
          updated_at: i.updated_at,
          url: i.html_url,
        })),
      };
    },

    async recentCommits(repo: string, limit: number) {
      const { owner, name } = parseRepo(repo, opts.allowedOwners);
      const r = await get(`/repos/${owner}/${name}/commits`, { per_page: limit });
      return (Array.isArray(r) ? r : []).slice(0, limit).map((c: any) => ({
        sha: String(c.sha).slice(0, 7),
        message: String(c.commit?.message ?? "").split("\n")[0],
        author: c.commit?.author?.name ?? null,
        date: c.commit?.author?.date ?? null,
      }));
    },
  };
}

export type GithubClient = ReturnType<typeof createGithubClient>;
