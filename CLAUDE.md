# n8n lab

A workspace for designing, testing and optimising n8n workflows to production standard with Claude Code, for client
automation work and for demos.

## How work runs here

1. On any n8n task, follow `using-n8n-mcp-skills` (loaded below) to pick the specialist skills, then
   **`n8n-delivery-bar`**: its gates decide when a flow is done.
2. Build with the `n8n-mcp` MCP server (this folder's `.mcp.json`). It holds the documentation for every node,
   validation, and, once the lab's n8n is running, create, test and read-execution tools against it.
3. Each flow gets `flows/<slug>/README.md` (brief, results, runbook), `fixtures/<slug>/` (test inputs) and its
   exported JSON in `workflows/`.

## Lab commands (run from this folder)

| Command | What it does |
|---|---|
| `node scripts/n8n.mjs start` / `stop` / `status` | Local n8n on http://127.0.0.1:5678 (localhost only). About 0.5 to 0.6 GB of RAM: stop it when you're done |
| `node scripts/bootstrap.mjs` | One-time: owner account, API key and MCP token, written to `.env` |
| `node scripts/smoke.mjs` | The gate for the setup itself: validate, deploy, run good and bad inputs, read executions, delete |
| `node scripts/load-test.mjs --url <webhook> --n 200 --c 10 --workflow <id>` | Gate 6: caller latency plus n8n execution times |
| `node scripts/export-workflows.mjs` | Gate 7: writes every workflow to `workflows/` for git |

## Rules

- **Lab instance only.** Never point the MCP server at a client's production n8n. Copy their flow into the lab, or use
  their staging instance with a scoped API key, and only with the client's written agreement.
- **Ask the repository owner before** connecting a real account (Notion, Slack, Google, Anthropic or OpenAI keys),
  sharing a flow publicly, or sending anything to a client.
- Secrets live only in `.env` (gitignored) and in n8n's own credential store, never in `.mcp.json`, workflow JSON or
  git.
- n8n-mcp telemetry is off (`scripts/mcp.mjs` sets it) and n8n's own diagnostics are off (`scripts/n8n.mjs`). Keep
  both off.
- Pinned versions: n8n and n8n-mcp in `tools/*/package.json`, the skills pack in
  `.claude/skills/_n8n-skills-upstream/PINNED.txt`. Upgrade on purpose, then rerun `scripts/smoke.mjs`.
- Decisions and results go in `docs/` as dated files with sources.

## Skill router (from the n8n-skills pack)

@.claude/skills/using-n8n-mcp-skills/SKILL.md
