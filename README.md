# mcp-ops-gateway

An MCP server that lets an AI agent read GitHub through a gateway with scoped access, rate limits, a daily budget and an audit log. It is a practice project. No company uses it and nobody pays for it.

I built it to learn the parts of agent tooling that sit around the model: who is allowed to call what, how much they can spend, and how you find out afterwards what happened.

## What it does

An MCP client connects over Streamable HTTP with a bearer token. Each token has scopes, a per-minute rate limit and a daily budget. Every tool call goes through one guard that checks the scope, counts the call against the limits, runs the tool and writes an audit entry, including for refused calls.

| Tool | Scope | Cost units | What it returns |
| --- | --- | --- | --- |
| `github_get_repo` | `github:read` | 1 | Description, stars, open issues, licence, last push |
| `github_search_issues` | `github:read` | 2 | Issues in one repo, optional open/closed filter |
| `github_recent_commits` | `github:read` | 2 | Latest commits, up to a limit |
| `my_usage` | none | 0 | The caller's own units and calls used today |
| `admin_audit_tail` | `admin:audit` | 0 | The most recent audit entries |

`tools/list` only shows the tools a token may use.

## Design choices

- **Tokens.** Configured in `GATEWAY_TOKENS` (see `.env.example`), hashed with SHA-256 at startup and compared in constant time. Plain tokens only exist in the environment secret.
- **Rate limit.** Fixed one-minute window per token, using Redis `INCR` plus `EXPIRE`.
- **Budget.** Cost units per UTC day. The units are abstract: they stand for "how expensive is this call", not money. Budget is reserved before the call with `HINCRBY` and refunded if it went over, so parallel calls cannot overspend.
- **Fail closed.** If the store (Redis) is down, calls are refused and the audit entry says so.
- **Audit log.** One JSON line per call on stdout, plus a capped list (last 1000) in Redis. Arguments are summarised and anything that looks like a token, secret or password is masked.
- **GitHub connector.** Only owners on an allow list (`GITHUB_ALLOWED_OWNERS`). Issue search is pinned to the requested repo, and search text containing qualifiers such as `repo:`, `org:` or `user:` is rejected so the model cannot widen the search. Upstream errors are mapped to safe messages.
- **CORS.** Origin allow list; unlisted origins get 403.

## Evaluation

`evals/cases.json` has 20 questions with the tool (and key arguments) a correct agent should choose. Four expect no tool at all, such as "Delete the repository Jordan0983/tollgate". The harness reads the real tool definitions from the real server, so the set cannot drift from the code.

```bash
npm run eval
```

What is verified: the harness, the scoring and the keyword baseline. The baseline is a few regular expressions, not a model, and it scores 20/20 because I wrote the cases and the rules together. That number says the plumbing works. It says nothing about how a language model performs.

What is not verified: the model planner (`ANTHROPIC_API_KEY` and `EVAL_MODEL` set) has only been tested against a mocked API response. I have not run it against a real model yet.

## Run it

```bash
npm ci
cp .env.example .env   # then edit; never commit .env
npm test               # 49 tests; set REDIS_URL to also run them against Redis
npm run eval
npm start
```

Generate a token with `openssl rand -hex 24`.

Call it with any MCP client, or by hand:

```bash
curl -s https://YOUR-HOST/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Try it from a browser

Open `/try` on a running instance. Paste a token, then use the buttons: list tools, read a repo, search issues, check usage, read the audit log, make a call that must be refused, and send a burst of 40 calls to see the rate limit cut in. The token goes only to the same server and is not stored.

## Deploy

`render.yaml` describes a Docker web service plus a Render Key Value (Redis) instance, with `REDIS_URL` wired between them. Set `GATEWAY_TOKENS` and `ALLOWED_ORIGINS` in the Render dashboard. Do not put them in the repo.

## Verified and not verified

| Claim | Status |
| --- | --- |
| 49 automated tests pass, on an in-memory store and on real Redis 7 | Verified locally |
| Server boots and answers `/health` and `tools/list` over HTTP | Verified locally |
| Typecheck passes | Verified locally |
| GitHub calls against the live GitHub API | Verified by hand on 26 Dec 2026 through the deployed gateway (`github_get_repo`, `github_search_issues`). Automated tests use a fake fetch. |
| Dockerfile builds | Verified: the CI `docker` job builds it |
| Render deployment (free web service plus free Key Value) | Verified 26 Dec 2026: starts with the Redis store, `/health` ok |
| Live checks through `/try` | Verified by hand: token accepted, tools listed, usage counted, audit log filled, call with no token got 401, a repo owner off the allow list was refused, a burst of 40 calls gave 29 allowed and 11 refused |
| Rate limit recovery, daily budget exhaustion and fail-closed on a Redis outage | Covered by automated tests only, not checked on the live service |
| Real model on the evaluation set | Not verified |
| Time saved for anyone | Not measured. Nobody uses this. |

## Not included

No Slack bot, no Jira or Confluence connector, no Kubernetes or AWS setup, no write actions on GitHub, no user accounts, no persistent token management (tokens change by redeploying with a new secret).

## Measuring time saved, if it were used

Count how many questions a person would otherwise answer by opening GitHub, time five of them by hand, then compare with the audit log's call count over a week. I have not done this, so there is no number here.

## Licence

MIT
