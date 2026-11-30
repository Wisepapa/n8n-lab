# Lab setup: decisions and results (30 Nov 2026)

**Goal:** Claude Code builds n8n workflows that are checked by running them on a real n8n instance, instead of being
written from memory. Every flow is designed from the live node schemas, validated, deployed, exercised with good and
bad inputs, load-tested and handed over with a runbook.

## Decisions

| # | Decision | Why | Revisit when |
|---|----------|-----|--------------|
| 1 | A standalone repository for n8n work | Its MCP server, skills and n8n instance stay out of other projects' context | A client needs its own repository |
| 2 | **n8n-mcp 2.104.2** (czlonkowski, MIT) as the MCP server, run through `scripts/mcp.mjs` | Documentation for 1,084 nodes, `validate_workflow`, and create, test and execution tools against a live n8n: the gate that stops Claude making up node parameters | A new n8n-mcp release; rerun `scripts/smoke.mjs` after upgrading |
| 3 | n8n-mcp telemetry **off** (`telemetry disable`, plus `N8N_MCP_TELEMETRY_DISABLED=true` in the wrapper) | On by default; it sends tool usage and sanitised workflow structures (n8n-mcp's PRIVACY.md) | Never |
| 4 | **n8n-skills** (czlonkowski, MIT, 15 skills, commit `ecdeca6`, 18 Nov 2026) copied into `.claude/skills/`, without its hooks | The craft knowledge: expressions, error handling, sub-workflows, AI agents, self-hosting. The hooks need bash and jq, which the Windows development machine lacks, so the router skill is loaded through `CLAUDE.md` instead | If Claude skips the skills in practice: port the hooks to Node |
| 5 | Our own skill, **`n8n-delivery-bar`**: the standard and 8 ordered gates (brief, design, static check, deploy, behaviour, load, export, handover) | The pack teaches nodes; nothing in it requires test inputs for the bad cases, load numbers or a handover. This skill closes that gap | After the first real client flow, from what it missed |
| 6 | **Local n8n 2.49.9** (latest stable, released 30 Nov 2026) installed through npm, localhost only, started and stopped on demand | The n8n Cloud free trial has no API ("The n8n API isn't available during the free trial"), so Claude could not build or test there. Local costs nothing and keeps test data on the machine | npm installs are deprecated from n8n 3.0: move to Docker or a server then |
| 7 | Secrets only in `.env` (gitignored) and n8n's credential store; `.mcp.json` holds none | Keys never reach git or a shared config | Never |
| 8 | Node 24.14.1 kept, although n8n-mcp asks for ^24.22.1 (an `EBADENGINE` warning) | The machine's Node is shared with other projects. n8n-mcp was tested and runs on 24.14.1 | Any n8n-mcp failure that looks like a runtime error |
| 9 | n8n-mcp `WEBHOOK_SECURITY_MODE=moderate` | The default, `strict`, blocks localhost, so the MCP server could not reach the lab ("SSRF protection: Localhost access is blocked in strict mode"). `moderate` allows localhost only and still blocks private IPs and cloud metadata (`dist/utils/ssrf-protection.js`) | Never `permissive` |
| 10 | Lab n8n: instance-level MCP on, `autoExposeNewWorkflows: true` | Lets `n8n_test_workflow` run with pinned data (sample data in place of Notion or Slack credentials) without a per-workflow toggle | Never on a client instance: there, each workflow is exposed by hand |

## Results (30 Nov 2026)

`node scripts/smoke.mjs`: **all 13 checks passed** on the third run, and again on a rerun the same day. Path: MCP tools loaded (29), health ok,
`validate_workflow` strict with 0 errors and 2 warnings, create, publish, webhook registered, good input → 200 with
the email normalised, bad input → 400, both executions listed with per-node timings, a 60-request load burst, export
to `workflows/`, then unpublish, delete and a read-back to confirm.

The first two runs failed, and each failure became a check (now in the `n8n-delivery-bar` skill):
1. A call right after publishing got 404 "not registered": the webhook registers after publish returns.
2. Deleting a published workflow is refused, and unpublishing is asynchronous ("still being unpublished").
3. The first cleanup counted "the tool didn't throw" as success, which left a live webhook that answered the next run.

Baseline on the development laptop (8 GB RAM, SQLite, a 5-node webhook flow, concurrency 6, 60 requests): 17.9
requests a second, caller p50 326 ms and p95 406 ms, n8n execution p50 189 ms and p95 273 ms, 0 errors. n8n used
about 530 MB of RAM. These numbers compare versions of a flow on one machine; they don't predict production capacity
on a server.

Install: n8n 2.49.9 took 15 minutes (2,248 packages). Disk use: about 45 MB of cache and 9 MB of data, plus
`node_modules`.

## Not chosen

- **n8n's own instance-level MCP as the only server:** fewer tools, and no offline node documentation or validation
  profiles. It is still switched on in the lab, because n8n-mcp's pinned test method (sample data standing in for
  credentialed nodes such as Notion and Slack) runs through it and needs `N8N_MCP_ACCESS_TOKEN` (n8n 2.34+).

## First build: the creative desk (30 Nov 2026)

`flows/creative-desk/` (an intake API, a worker and an error alert) passed all 8 gates except the live accounts.
Results, cost per brief, runbook and accepted risks are in its README. Decisions taken there:
- Intake answers a repeat with `200 already_received`, not 409: a sender that retries must see success.
- The worker writes briefs with Claude Opus 5.5, because brief writing is judgement work and a cheaper model is the
  client's call, not the builder's. It repairs malformed JSON with Claude Sonnet 5.5.
- Intake saves data for failed executions only: measured p95 went from 3.3 s to 1.8 s under 10 concurrent requests.
- A queue and a worker, instead of doing the AI work inside the webhook: the caller never waits on Claude, Notion or
  Slack, and a burst queues instead of hitting rate limits.

Open: connect the Slack, Anthropic and Notion accounts, then run 10 real briefs to measure cost and quality before
publishing the worker.

## Sources

- n8n-mcp README and Claude Code setup: https://github.com/czlonkowski/n8n-mcp (README.md, docs/CLAUDE_CODE_SETUP.md,
  PRIVACY.md)
- n8n-skills README: https://github.com/czlonkowski/n8n-skills
- n8n npm installation (Node 20.19 to 24.x): https://docs.n8n.io/hosting/installation/npm/
- n8n API authentication and the trial limit: https://docs.n8n.io/api/authentication/
- n8n instance-level MCP (build and edit from 2.13.0): https://docs.n8n.io/connect/connect-to-n8n-mcp-server
- n8n releases (2.49.9 stable, 30 Nov 2026): https://github.com/n8n-io/n8n/releases
- npm registry: `npm view n8n-mcp` (2.104.2, 27 Nov 2026; engines ^24.22.1)
