# Creative desk

Turns a raw client request into a prioritised, AI-written creative brief, a Notion card and a Slack handoff, without
duplicates and without losing a request when an API fails. Built as a demo of agency operations work, connecting a
webhook, Claude, Notion and Slack, to the lab's `n8n-delivery-bar` gates.

## Brief (gate 1)

**Trigger.** `POST /webhook/creative-request` from any form or tool (Notion form, Tally, Typeform, a script).

**Input** (JSON body):

| Field | Rule |
|---|---|
| `client` | required, 1 to 120 characters |
| `title` | required, 1 to 200 characters |
| `deliverable` | one of `social_post`, `video`, `landing_page`, `email`, `ad_set`, `other` |
| `deadline` | required, ISO date (`2026-12-04`), today or later |
| `brief` | required, 20 to 5,000 characters of the client's own words |
| `requested_by` | required, an email address |
| `request_id` | optional; the sender's own id. If absent, the key is a hash of client, title, deadline and requester |

**Outputs.**
- Intake answers at once: `202 {status: "queued", request_key}`; `200 {status: "already_received"}` for a repeat;
  `400 {error: "validation_error"}` with the expected shape; `500 {error: "internal_error"}` if storage fails.
- Within about a minute, the worker writes a structured brief (objective, audience, key message, deliverables, tone,
  open questions) with priority P1 to P3 from the deadline, creates a Notion card and posts a Slack handoff with the link.

**Volume.** An agency desk: about 30 to 60 requests a day; peak about 10 a minute at a campaign launch. Load test at
2x peak and well beyond (the test uses 200 requests at concurrency 10).

**Latency.** Intake p95 under 1 second at the caller. Brief, card and handoff within 2 minutes of intake.

**Shape.** Three workflows, because intake must not wait on an LLM, Notion or Slack:
1. `creative-desk-intake`: webhook → validate → request key → seen before? → queue row → reply.
2. `creative-desk-worker`: every minute → claim up to 5 queued rows → priority → AI brief → Notion card (once) →
   Slack handoff → mark done; on any failure count the attempt, retry up to 3 times, then mark failed and alert.
3. `creative-desk-error-alert`: Error Trigger → log row → Slack alert, for whatever the error branches miss.

## Failure list (gate 1): each line has a handler or an accepted risk

| # | What breaks it | Handling |
|---|---|---|
| F1 | The sender retries (timeout, double click, form resubmit) | Request key; a seen key gets `200 already_received`, never a second row |
| F2 | Two identical requests in the same few milliseconds | Queue write is an upsert on `request_key`, so both collapse to one row. Accepted: both get `202` with the same key |
| F3 | Missing or malformed fields, past deadline, oversized brief | Checked before any work; `400 validation_error` echoing the expected shape |
| F4 | Data Table write fails | Error output → `500 internal_error`; the error workflow logs it |
| F5 | LLM 429/5xx or timeout | Node retries (3 tries, 5 s apart), then the attempt counter: retry next minute, failed after 3 |
| F6 | LLM returns JSON that doesn't match the schema | Structured parser with auto-fix; still failing → attempt counter |
| F7 | Notion fails after the brief was written | Attempt counter; on retry the brief is regenerated, no card exists yet, so nothing duplicates |
| F8 | Slack fails after the Notion card exists | Card URL is saved on the row first; the retry skips Notion and only posts to Slack, so there's never a second card |
| F9 | A worker run overlaps the next one | Rows move to `processing` as soon as they are claimed. Accepted: two runs claiming in the same instant could both take a row; runs are a minute apart and take seconds |
| F10 | Credential expires | Same path as F5 to F8: attempts, then `failed` plus an alert naming the node |
| F11 | Slack itself is down when an alert is due | The failed row (status, last error) stays in the Data Table; the alert workflow writes its log row before posting |
| F12 | A burst bigger than expected | Intake only writes a row (fast). The worker takes 5 a minute, so the LLM and Notion rate limits are never hit; the queue absorbs the burst |

## Results (30 Nov 2026, n8n 2.49.9 with SQLite on an 8 GB laptop)

| Gate | Result | Evidence |
|---|---|---|
| 3 Static | 0 errors on all three workflows (strict profile). Remaining warnings are understood: two `executeOnce` notices (intended), Slack rate-limit hints (each Slack node retries 3 times), and the editor dropdown label of the Notion data source | `node scripts/deploy.mjs flows/creative-desk/<file>.json` |
| 4 Deploy + read-back | intake 10, worker 21, alert 2 connections match the files; 2 + 5 error outputs, all wired | same command |
| 5 Behaviour: intake | **15 of 15 cases pass**: queued, exact repeat, repeat with different case and spaces, own `request_id` and its repeat, 8 kinds of bad input (400), missing and wrong key (403) | `node scripts/run-cases.mjs fixtures/creative-desk/intake-cases.json` |
| 5 Behaviour: race | 20 identical requests at once: **one row**; replies 2 × 202, 18 × 200 | `load-test.mjs --n 20 --c 20 --body fixtures/creative-desk/load-same.json` |
| 5 Behaviour: worker, happy path | 2 requests in one run, each paired with its own brief and card (no cross-over); both `briefed`, P2 for a 3-day deadline | pinned run through n8n-mcp's `n8n_test_workflow`, with the pins in `fixtures/creative-desk/worker-pins-happy.json` |
| 5 Behaviour: rendered text | Notion title, Notion page (every section) and Slack message rendered by n8n's own expression engine | `node flows/creative-desk/render-check.mjs` |
| 5 Behaviour: failures | With no credentials, so every Claude, Notion and Slack call really fails: attempts 1 → 2 → 3, then `failed`; a row that already has its card retries Slack only and never gets a second card; Claude called only for the row that needs a brief; when the gave-up alert also fails, it is logged and the other rows carry on | `node flows/creative-desk/failure-check.mjs` |
| 6 Load: intake at the brief's rate | 40 requests one at a time, 0 errors. Caller p95 **308 ms** (run 1) and **768 ms** (run 2, laptop busier); n8n p50 155 ms. Target: p95 under 1 s | `load-test.mjs --n 40 --c 1` |
| 6 Load: intake under stress | 200 requests at concurrency 10, 0 errors. Saving every successful run's data was the hidden cost: turning it off took p95 from **3,302 ms to 1,805 ms** and throughput from 4.9 to 6.6 a second. The rest is SQLite's single writer; Postgres removes it in production | profile: queue write p50 763 ms, lookup 152 ms, all other nodes under 30 ms |
| 6 Load: worker | Bounded by design at 5 requests a minute. Claude's own latency not measured yet (no key) | — |
| 7 Export | All three exported to `workflows/` | `node scripts/export-workflows.mjs` |

**Fixed during testing** (each one is now a check that runs every time):
1. The Notion step pointed at `databaseId`; Notion v3 uses `dataSourceId`. The strict validator's "won't be used" warning caught it.
2. A placeholder ID in the wrong format stopped the **whole** worker from starting (`WorkflowHasIssuesError`), even though that node is only reached later.
3. A failed gave-up alert stopped the run, leaving the other requests in `processing`. The alert now has an error route that logs to `ops_errors`.
4. n8n 2.x won't link an unpublished error workflow; the deploy script now says so instead of failing.

## Cost per brief (estimate; measure on the first 10 real runs)

Prices from Anthropic's Claude API model table (read 3 Nov 2026), per million tokens: Claude Opus 5.5 $4 in / $20 out,
Claude Sonnet 5.5 $2 / $10, Claude Haiku 5.5 $0.10 / $0.50. A typical request is about 700 input tokens and about
300 output tokens of brief, plus adaptive thinking (unknown until measured; assumed 0 to 1,500 tokens).

| Model for the brief | Per brief | 60 a day, per month |
|---|---|---|
| **Claude Opus 5.5** (built in; brief-writing is judgement work) | about $0.01 to $0.04 | about $15 to $70 |
| Claude Haiku 5.5 (client's choice if cost matters more than quality) | about $0.0002 to $0.001 | under $2 |

The JSON fixer (Sonnet 5.5) only runs when a reply doesn't match the schema. The model is the client's decision, made
on 10 real briefs side by side, not on price alone.

**n8n Cloud note.** n8n Cloud plans count executions. A one-minute schedule is about 43,200 executions a month even
with an empty queue. On Cloud, change the schedule to every 15 minutes as a sweeper and start the worker from intake
right after queueing (Execute Workflow, without waiting). Check the client's plan before go-live. Self-hosted n8n
doesn't count executions, but set execution pruning so a year of empty runs doesn't fill the database (see the
`n8n-self-hosting` skill).

## Handover (gate 8)

### Go live, in this order
1. **Slack:** create the credential, select it on the three Slack nodes, create `#creative-requests` and `#ops-alerts`,
   then publish `creative-desk-error-alert`. Run `node scripts/deploy.mjs` on `intake.json` and `worker.json` again;
   the WARN line disappears and both are linked to the alert.
2. **Claude:** create the Anthropic credential and select it on both model nodes. Leave **Thinking mode on Adaptive**:
   Claude Opus 5.5 rejects "Disabled".
3. **Notion:** a database with these properties: `Name` (title), `Client` (text), `Priority` (select: P1, P2, P3),
   `Deadline` (date), `Status` (select with `Brief ready`), `Requested by` (email). Share it with the integration, put
   its data source ID in place of `00000000000000000000000000000000` in `worker.json`, and deploy.
4. Run 10 real requests, read the briefs and the token use on the model node, then publish the worker.

### Day to day
| Need | Do this |
|---|---|
| Send a request | `POST /webhook/creative-request` with header `X-Desk-Key` and the JSON above |
| See what's happening | Data table `creative_requests`: `status`, `attempts`, `last_error`, `notion_url`. Failures: `ops_errors` |
| Retry a failed request | Fix the cause, then set its row to `status = retry`, `attempts = 0` |
| Pause the desk | Unpublish the worker. Intake keeps accepting and queueing |
| Rotate the intake key | Change the credential "Creative desk intake key" and `DESK_INTAKE_KEY` in `.env`; tell the senders |
| A row says `carded` | Notion card exists, Slack failed and the run stopped before counting it. Set it to `retry`: Slack only |

### Accepted risks
- Two worker runs claiming the same row in the same instant (runs are a minute apart and take seconds).
- If "Mark briefed" fails after Slack posted, a retry can post the Slack message twice (never a second card).
- Not yet run against real Claude, Notion or Slack: the requests they receive were checked by rendering and by
  reading n8n's code, not by a live call.
