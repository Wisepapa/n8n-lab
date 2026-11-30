---
name: n8n-delivery-bar
description: "Use on every n8n build, review, fix or optimisation in this lab, right after using-n8n-mcp-skills routes you. It sets the bar a production n8n engineer works to (failure-first design, idempotent side effects, fixtures for the bad cases, measured performance, a handover a stranger can run) and the ordered gates a flow must pass, with evidence, before anyone calls it done. Also use when asked to review someone else's workflow or to say whether a flow is production-ready."
---

# n8n delivery bar

The n8n-mcp skills pack teaches the nodes. This skill sets the bar and the gates. **A flow is done when every gate
below has passed and the evidence is in its folder, not when it validates or when one manual run looked right.**

Facts about nodes, parameters, typeVersions and env vars come from the MCP tools (`get_node`, `search_nodes`,
`tools_documentation`) and the pack's skills, never from memory: n8n changes every week. This file holds no such facts.

## The bar

1. **Start from the failure list, not the happy path.** Before the first node, write down what will break it:
   duplicate delivery, upstream 429 and 5xx, malformed or missing fields, an empty list, an oversized payload, a
   failure halfway through a batch, an expired credential, a person editing the same record at the same time. Every
   line gets a node or setting that handles it, or the words "accepted, because ...".
2. **Every side effect survives being run twice.** Senders retry, n8n retries, people press replay. Writes are
   upserts keyed on a stable id, or are deduplicated before they happen (pack: n8n-error-handling,
   n8n-node-configuration).
3. **Acknowledge fast, work after.** A webhook answers within the caller's timeout; slow work runs after the response
   or in a sub-workflow (pack: n8n-workflow-patterns, n8n-subworkflows).
4. **Bound everything.** Batch size, pages fetched, items per run, waits between calls, HTTP timeouts, LLM max
   tokens. An unbounded loop is a bill or an outage waiting for a big input.
5. **Native nodes first.** Code or HTTP Request only with a sticky note that starts `Why Code:` / `Why HTTP:` and says
   what the native node could not do.
6. **Fail loudly, to a person, with enough to replay.** Every production flow has an error workflow set. The alert
   names the workflow, the node, the execution link and the input's key.
7. **Numbers, not adjectives.** "Fast", "scales" and "cheap" are banned without a number from the load test
   (p50/p95 latency, error rate, executions per minute) and a cost per run (LLM tokens and executions).
8. **A stranger can run it.** Node names say what the node does; sticky notes say why. Each flow has a README: trigger,
   inputs, outputs, credentials, volume, failure behaviour, how to replay, who owns it.
9. **Git is the source of truth.** The exported JSON in `workflows/` is the flow. UI edits get exported before the
   session ends, and the diff is read.

## The gates, in order (don't skip ahead)

| # | Gate | Passes when | How |
|---|------|-------------|-----|
| 1 | Brief | `flows/<slug>/README.md` states trigger, inputs, outputs, volume (per day, peak per minute), latency need, and the failure list | Write it with the person asking; ask only what changes the design |
| 2 | Design | Every node was chosen with `search_nodes` / `get_node`; typeVersions come from `get_node`; reuse checked with `n8n_list_workflows` | MCP tools; pack: n8n-workflow-patterns |
| 3 | Static | `validate_workflow` with the strictest profile: 0 errors; each warning fixed or noted in the README | MCP; pack: n8n-validation-expert |
| 4 | Deployed | Created on the **local lab instance** only | `n8n_create_workflow`; never a client's production instance |
| 5 | Behaviour | `fixtures/<slug>/` holds happy, malformed, duplicate, empty and upstream-failure cases (plus large, if size can vary); each one runs, and its execution shows the path you expected, error paths included | `n8n_test_workflow` (`trigger`, or `pinned` for credentialed nodes), then `n8n_executions` |
| 6 | Load | Run at 2x the brief's peak; README records p50/p95, error rate, executions per minute and n8n's memory during the run | `node scripts/load-test.mjs` |
| 7 | Exported | `node scripts/export-workflows.mjs`; the git diff has been read | Script + `git diff` |
| 8 | Handover | README has the results table, the cost per run and a runbook (replay, pause, rotate a credential) | Write it for the client's least technical operator |

Report each gate as passed with its evidence (the execution id, the numbers), never as "should work".

## Optimising a slow or costly flow

Measure before touching anything: pull a few slow executions with `n8n_executions` and read the per-node timings in
the run data. Fix the biggest number first, then measure again. Usual suspects, roughly in order: one HTTP or LLM
call per item where a bulk endpoint, batching or parallelism within the rate limit would do; a large model doing a
classification a small model or a rule can do; Code that loops per item over a big array; binary data held in memory;
every execution's full data saved in production; one process doing all the work where queue mode with workers fits.
The pack's n8n-self-hosting, n8n-binary-and-data and n8n-agents skills hold the settings. Record before/after numbers
in the README.

## Reviewing a flow (yours before "done", or someone else's)

Pass/fail with evidence on each: failure list exists and is handled; side effects are idempotent; webhook acknowledges
in time; every loop and call is bounded; error workflow is set and the alert is replayable; credentials live in n8n
credentials, never in nodes, Code or expressions; no Code/HTTP without its "Why" note; node names and notes explain the
flow; fixtures cover the bad cases; load numbers and cost per run are recorded; JSON is in git.

## Blind spots (where strong builders still slip)

- Testing only through the editor's manual run: the production webhook URL, activation and real payload shapes differ.
  Test through the trigger, as the caller will.
- Expressions that reference nodes by name break silently when a node is renamed. Rename, then re-run the fixtures.
- Item pairing gets lost after Code and merge steps, so data from one record lands on another. A fixture with two or more
  items catches it; a single-item fixture never does.
- A green validation treated as done. Validation checks the shape; only gates 5 and 6 check behaviour.
- AI Agent outputs trusted as structured data without a parser and a fallback branch for when the model returns
  something else.

Seen in this lab (n8n 2.49.9, n8n-mcp 2.104.2, 30 Nov 2026). The first three are checked by `scripts/smoke.mjs`; the
rest were found building the creative desk, and its README says where each is checked:

- **Publishing returns before the production webhook exists.** The first call straight after `activateWorkflow` got
  404 "not registered"; a second call a moment later worked. Wait for registration before the first test, and warn a
  client that a just-published flow needs a moment.
- **A published workflow can't be deleted, and unpublishing finishes later.** Delete returns "Cannot delete a published
  workflow", then "still being unpublished" for a short while. Unpublish, retry, then read back to confirm it's gone.
- **A tool call that didn't throw proves nothing.** n8n-mcp returns `success: false` inside a normal response. Check
  `success`, then read the state back. A smoke run that missed this left a live webhook that answered the next run's
  load test.
- **One invalid parameter anywhere stops the whole workflow from starting** (`WorkflowHasIssuesError`), even on a
  branch the run never reaches. Placeholders must pass the field's format check (a zero ID, not `SET-ME`).
- **An alert node without an error route can stop the batch.** In a per-item worker, a failed alert for one item
  halted the run and stranded the others. Give alert nodes an error route that logs and moves on.
- **An error workflow must be published before it can be linked**, and publishing needs its credentials. Connect the
  alert channel first.
- **Saving every successful execution is a hidden write cost.** On the lab's SQLite it nearly doubled tail latency under
  concurrency. For high-volume intake flows, save errors only; the business record lives in your own table.
- **Pinned nodes never evaluate their parameters.** A pinned test proves the wiring, not the text a node would send.
  Render the expressions through n8n (see `flows/creative-desk/render-check.mjs`).
