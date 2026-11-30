# Payables desk

An accounts-payable back office built in n8n. A supplier invoice comes in, Claude reads it, and rules check it
against a register of trusted suppliers and the agreements made with them. Small invoices that fit an agreement are
approved with no one touching them, a budget owner approves the rest, and a weekly payment run builds one ISO 20022
pain.001 file that a person signs off. **The model only reads; every money decision is a rule or a person.**

Requirements: [the brief](../../docs/2026-11-30-payables-desk-brief.md) and
[the supplier register](../../docs/2026-11-30-supplier-register.md); decisions taken while building:
[build record](../../docs/2026-11-30-payables-desk-build.md). The IBAN, totals and pain.001 rules are ported from
[invoice-to-iso20022](https://github.com/Wisepapa/invoice-to-iso20022), a Python project.

## 1. Brief (gate 1)

| | |
|---|---|
| Triggers | supplier invoice by email (IMAP) or the upload form; register changes, approvals and run sign-offs through the desk's API (header key), which Slack links or forms call |
| Inputs | a PDF invoice; or an already-extracted invoice as JSON (the API endpoint, which ERPs and the tests use) |
| Outputs | invoice rows with a status and reasons; an audit row for every state change; messages to people (an outbox that the Slack notifier sends); one pain.001.001.09 file per signed run, written to `bank-mock/outbox/` (**a mock bank**) |
| Volume | about 100 invoices a day for a 50-person company; peak 30 a minute when a month-end batch is forwarded at once |
| Latency | the API answers in under 1 s at peak; extraction may take a minute (it's queued work) |
| People | AP clerk (exceptions), budget owners (approvals), finance manager (register changes, escalations, run sign-off) |

Desk settings (constants at the top of `build.mjs`; change them there and rebuild): approval threshold **EUR 1,000**, escalation after **48 h**,
expected invoices nudged from **day 10** of the month, SEPA euro payments only.

## 2. Failure list (each line has a node or setting, or "accepted, because")

| # | What breaks it | Handled by |
|---|---|---|
| F1 | The same invoice sent twice (resend, two inboxes, retry) | key = SHA-256 of supplier VAT ID + invoice number; a repeat answers `200 already_received`; the write is an upsert on the key |
| F2 | Malformed or missing fields | the IF node at each endpoint answers `400` with the expected shape |
| F3 | Model misreads a field | the model never decides: totals arithmetic, IBAN mod-97, and the register and agreement checks catch it |
| F4 | IBAN-change fraud (business email compromise) | IBAN must equal the register's verified IBAN; otherwise the invoice is held, the supplier goes `on_hold`, and only a four-eyes change with a call-back puts a new IBAN in |
| F5 | Someone changes the register alone | every change is a pending row; the approver must not be the submitter (rule, answers `403`) |
| F6 | Overbilling, a second invoice for the month, an expired contract, a cap overrun | the agreement checks |
| F7 | An approver never answers | the hourly sweeper escalates to the finance manager after 48 h |
| F8 | A payment in the run is invalid (edited row, bad IBAN, non-Latin name) | the run validates every payment; one bad payment blocks the whole run, so no file is half-sent |
| F9 | The bank's payee-name check (VoP) says Close Match, No Match or Not Possible | that payment leaves the run before sign-off and becomes an exception |
| F10 | Something changed between preparing the run and signing it | sign-off re-checks every supplier's status and IBAN; any change blocks the run |
| F11 | The same person prepares and signs a run | `403`; a run prepared by the schedule can be signed by any one person |
| F12 | Data-table write fails | retries 3 times, then `500` "retry with the same body" (safe because of F1) |
| F13 | Slack or Claude down, or key expired | messages wait in the outbox and retry; extraction retries 3 times, then the clerk is told |
| F14 | Scanned invoice with no text layer | the clerk is told; accepted for the MVP because vision extraction is a later step |
| F15 | Credit note | held for the clerk to offset; never paid out |
| F16 | Foreign currency | held: the SEPA file pays euros only |
| F17 | A workflow fails unexpectedly | the error workflow logs to `ops_errors` and queues an alert |
| F18 | Expected monthly invoice never arrives | the sweeper nudges the clerk once per agreement per month |

## 3. Design (gate 2)

**Data tables:** `pd_suppliers` (the trusted register), `pd_agreements` (expected costs), `pd_changes` (pending
register changes), `pd_invoices`, `pd_runs`, `pd_audit`, `pd_outbox`, `pd_mock_bank_accounts` (the mock bank's
account records, for VoP), plus the lab's `ops_errors`.

**Workflows:**

| Workflow | Trigger | Published | Does |
|---|---|---|---|
| `payables-register` | `POST /webhook/pd-register-change`, `POST /webhook/pd-register-decision` | yes | four-eyes changes to suppliers and agreements |
| `payables-invoices` | `POST /webhook/pd-invoice`, `POST /webhook/pd-approval` | yes | the checks, the approval route, decisions |
| `payables-sweeper` | every hour | yes | escalations after 48 h; nudges for expected invoices |
| `payables-run` | `POST /webhook/pd-run-prepare` (and Mondays 09:00), `POST /webhook/pd-run-signoff` | yes | VoP, pain.001, all-or-nothing, sign-off, the file to the mock bank |
| `payables-mock-bank` | `POST /webhook/pd-mock-bank-vop` | yes | **MOCK** of the bank's payee-name check |
| `payables-extract` | upload form; IMAP inbox | no: needs Claude and mailbox credentials | PDF to text, Claude extracts to a schema, posts to `pd-invoice` |
| `payables-notifier` | every minute | no: needs Slack | sends the outbox |
| `payables-error-alert` | error trigger | yes | logs and queues the alert |

Statuses: an invoice goes `exception`, `awaiting_approval` or `approved` at intake; then `rejected`, `in_run`,
`sent_to_bank`. A register change goes `pending`, then `applied` or `refused`. A run goes `awaiting_signoff`, then
`sent`, `blocked` or `cancelled`.

Workflows are generated by `build.mjs` (shared auth, retries, error routes, settings and check expressions defined
once); `node flows/payables-desk/build.mjs` rewrites the JSON files, and `scripts/deploy.mjs` deploys them.

## 4. Results (30 Nov 2026, n8n 2.49.9 with SQLite on an 8 GB laptop)

| Gate | Result | Evidence |
|---|---|---|
| 1 Brief | passed | sections 1 and 2 |
| 2 Design | passed | node versions from `get_node`; patterns reused from the creative desk (queue key, upsert, error routes, test scripts) |
| 3 Static | passed | `validate_workflow` strict: **0 errors** in all 8. Warnings left: `executeOnce` (intended), "webhooks should always respond" and "Code can throw" (every path has an explicit reply and every Code node an error route to the 500 reply), Slack rate limits (3 retries, then the outbox retries), and the notifier's channel chosen by expression (no cached name for the editor to show) |
| 4 Deployed | passed | 8 workflows on the lab instance, 6 published; read back: every connection matches the file; 58 error outputs, all wired |
| 5 Behaviour | passed | `scenarios.mjs`: **102 of 102** checks; `extract-check.mjs`: **8 of 8** |
| 6 Load | passed, with a ceiling | see below |
| 7 Exported | passed | `workflows/payables-*.json`; the creative-desk exports came out unchanged |
| 8 Handover | this README | |

**What gate 5 proved** (all through the published webhooks, as a caller would):
- **Register:** a pending supplier isn't trusted; the same change sent twice is stored once; the submitter can't approve
  their own change (403, even in capitals); a bad IBAN is refused at submission; a refused change isn't applied; 15
  suppliers and 13 agreements were built through four eyes.
- **Invoices:** all 20 clean invoices passed with **0 false exceptions** (18 approved by rule, 2 routed to their
  owner), and **every planted defect was caught**: the resent duplicate (no second row), credit note, USD invoice,
  totals mismatch, bad check digit, IBAN-change email (the supplier went on hold, then its next invoice was held),
  unknown supplier, 12% over a 5% tolerance, second rent invoice in a month, expired agreement, cap overrun, missing
  PO. The short-terms invoice was approved but due on the *agreed* 30 days, with the difference noted.
- **Approvals:** wrong person 403; a rejection needs a reason; deciding twice 409; the clerk is asked to tell the
  supplier why.
- **IBAN change:** the submitter can't approve it (403); no call-back, no change (422); after the call-back the new
  IBAN is verified and the supplier trusted again.
- **Sweeper:** 49 h without an answer escalates to the finance manager, once; the one fixed agreement with no invoice
  this month got one nudge; a second sweep sends nothing twice; the original approver can no longer decide.
- **Runs:** one invalid payment (an amount edited outside the desk to 95.005) **blocked the whole run**, with no file
  and every invoice still approved. The next run left out the bank's **Close Match** and **No Match** and an invoice
  approved before its supplier's IBAN changed; the preparer couldn't sign it (403); the finance manager signed it;
  the file (20 payments, EUR 11,322.60) **validates against the EPC pain.001.001.09 schema** and contains no
  left-out IBAN. A supplier put on hold between preparing and signing **blocked the sign-off** (409), and a
  cancelled run released its invoices.
- **Audit trail:** each of 36 invoices' last audit row matches its status; each of 30 register changes is recorded.
- **Waiting for accounts:** with pinned upload, PDF text and Claude output, the extraction went through the
  invoice endpoint and was checked like any invoice; with no Claude credential it failed 3 times and told the clerk, and nothing
  reached the desk; a scan with no text layer went to the clerk without calling Claude. With no Slack credential,
  messages stay queued with the attempt and error kept; messages for people are addressed to #payables and an alert
  to #ops-alerts; with a pinned Slack answer, each message was marked sent.

### The four AP metrics, on this fixture set

The fixture set is deliberately hard: 13 of 33 invoices carry a planted problem, so its rates describe the test,
not a real month.

| Metric | Ardent best-in-class | Desk, all 33 fixtures | Desk, the 20 clean invoices |
|---|---|---|---|
| Straight-through (paid with no one touching the invoice) | 49% | 45% (15 of 33) | 75% (15 of 20; the other 5: 2 owner approvals by design, 2 payee names the bank could not match, 1 invoice approved before its supplier's IBAN changed) |
| Exception rate | 9% | 27% at intake, 36% including the run | 0 false exceptions |
| Cycle time (receipt to approval) | 3.1 days | decided by rule at intake: 0.46 s (median intake time over 33 invoices, sent one at a time); owner approvals: as fast as the owner, escalated at 48 h | |
| Cost per invoice | $2.78 | see below | |

Benchmarks: Ardent Partners 2025 via vendor summaries (sources in
[the brief, section 3](../../docs/2026-11-30-payables-desk-brief.md#3-todays-baseline)).

**Cost per invoice** (counts measured, minutes and wage assumed):
- **Claude:** extraction is about 2,000 input and 500 output tokens on a one-page invoice (an estimate; measure it on
  the first 10 real invoices). At Opus 5.5 list prices ($4 and $20 per million tokens) that is about **$0.02**.
- **People:** this run needed 6 owner decisions, 12 exceptions and 1 run sign-off for 33 invoices. At an assumed 1 min
  per decision, 10 min per exception, 5 min per sign-off and EUR 25 an hour loaded, that's **EUR 1.65 an invoice on
  this hard set**. At best-in-class rates (9% exceptions) with 15% needing approval, the same assumptions give about
  **EUR 0.50**.
- **Hosting:** a small server at EUR 10–20 a month over about 2,200 invoices is about EUR 0.01.

### Load (gate 6): the invoice endpoint, on the approval path (7 table operations, including the message to the approver)

| Callers at once | Invoices | Throughput | p50 | p95 | p99 | Errors | n8n memory |
|---|---|---|---|---|---|---|---|
| 2 | 120 | 2.1/s (126 a minute) | 911 ms | 1,305 ms | 1,929 ms | 0 | 601 MB |
| 4 | 120 | 1.8/s | 2,060 ms | 3,450 ms | 5,879 ms | 0 | 603 MB |

The brief's peak is 30 a minute, so 2x peak is 1 a second: met, with room to spare. The ceiling is about 2 a second,
because each data-table operation costs 60 to 140 ms on SQLite on this 8 GB laptop (per-node timings, 10 invoices:
the 7 table operations took about 620 of 849 ms). Two fixes are in place. First, the past-invoice read is bounded to
the matched agreement; before that, it grew with every invoice from the supplier. Second, the reply now goes out
once the invoice is stored, before the audit row and the message are written: p50 went from 1,321 to 911 ms and
throughput from 1.3 to 2.1 a second at 2 callers. For more volume: Postgres and n8n queue mode.

Measured with `node scripts/load-test.mjs --url http://127.0.0.1:5678/webhook/pd-invoice --n 120 --c 2 --body
fixtures/payables-desk/load-invoice.json --header X-Desk-Key:PD_DESK_KEY` (then `--c 4`). The body file gives every
request a new invoice number, so no request takes the faster duplicate path.

## 5. Accepted risks and known gaps (read before going live)

- **Approver identity is only the API key plus the `decided_by` field.** Anyone holding the desk key can claim to be
  an approver. For production, approvals must come through Slack buttons (a Slack app whose interactivity URL calls
  `pd-approval`, with Slack's request signature checked) or SSO, and each role needs its own key.
- **One key for every endpoint** (register, approvals, runs, the mock bank). Split them before production.
- **Exceptions are resolved outside the desk.** There is no "re-check" endpoint yet. To release a supplier on hold,
  submit an `iban_change` with the IBAN confirmed on the call-back (four eyes); it sets the supplier back to trusted.
- **Credit notes are held, not offset** against the next invoice.
- **VIES is not called** (its disclaimer is unread): VAT IDs get a format check only.
- **The bank is a mock:** the VoP answers come from `pd_mock_bank_accounts`, and the file goes to a folder. A real
  bank's bulk VoP channel and file channel (EBICS or host-to-host) differ.
- **Unverified until real accounts are connected:** the upload form's file field name (`Invoice`) and the IMAP
  attachment name (`attachment_0`). Verify with one real upload and one real email.
- **Cap and PO totals read every invoice on that agreement:** fine for a year's agreement; keep a running total for
  long ones.
- **A PO billed twice has no test input yet.** The rule exists (reason `po_exceeded`), and the cap overrun that uses
  the same check is tested.
- The sweeper runs hourly whenever the lab's n8n is up.

## 6. Runbook

| Task | How |
|---|---|
| Set up on a new n8n | `node scripts/bootstrap.mjs`, `node flows/payables-desk/setup.mjs`, then deploy `error-alert`, `mock-bank`, `register`, `invoices`, `run`, `sweeper` with `--publish`, and `extract`, `notifier` without |
| Run the tests | `node flows/payables-desk/scenarios.mjs` (it **resets the desk's tables**), then `node flows/payables-desk/extract-check.mjs`. Before the 10th of a month the expected-invoice check is skipped, so the suite reports 101. The schema check needs Python 3 with `lxml` (the `PYTHON` variable picks the interpreter; default `python3`, or `python` on Windows) and the EPC `pain.001.001.09.xsd`: set `PD_PAIN001_XSD` to its path, or clone invoice-to-iso20022 next to this repository and run its `python scripts/setup.py`, which downloads the EPC schemas (they are not redistributed here) |
| Replay an invoice | send the same body again: stored ones answer `already_received`; one that failed with a 500 was not stored and is safe to resend |
| Pause intake | unpublish `payables-invoices`: senders get 404 and can resend later (duplicates are safe) |
| Rotate the desk key | new value in `.env` `PD_DESK_KEY`, then the n8n credential "Payables desk key", then every caller |
| A run was blocked | read `pd_runs.problems`; fix the payment or the register (four eyes), then prepare again: a blocked run sends nothing |
| See what happened to an invoice | `pd_audit` rows for its `invoice_key`, oldest first |
| Failed workflow | `ops_errors` and the `#ops-alerts` message (queued in `pd_outbox` until Slack is connected) |

**Go-live order (each step needs the account owner's approval):** Slack app and credential (publish the notifier; move approvals
to Slack buttons with signature checks); Anthropic credential (run 10 real PDFs and measure the cost, then publish
extraction); the mailbox; read the VIES disclaimer; a real bank channel and its VoP in place of the mock; Postgres
and queue mode for volume.
