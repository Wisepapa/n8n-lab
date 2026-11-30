# n8n lab

n8n workflows built with Claude Code to a written delivery standard, and checked by running them. Every flow here was designed from
the live node schemas, validated, deployed to a real n8n instance, tested with good and bad inputs as a caller would
send them, load-tested and handed over with a runbook. The numbers below are measured, not estimated, unless they say
otherwise.

## What's here

| Path | What it is |
|---|---|
| [`flows/payables-desk/`](flows/payables-desk/README.md) | **An accounts-payable back office.** A register of trusted suppliers and their agreed costs (every change needs a second person); invoice checks (IBAN check digits, totals, duplicates, changed IBANs held, agreement tolerance, caps and POs); approvals with 48-hour escalation; and a weekly ISO 20022 pain.001 payment run with the EU payee-name check, all or nothing, signed off by a second person. Claude only reads the invoice: every money decision is a rule or a person |
| [`flows/creative-desk/`](flows/creative-desk/README.md) | **A creative-request desk for an agency.** A webhook intake that validates, deduplicates and queues requests in milliseconds; a worker that writes a structured creative brief with Claude, files a Notion card and posts a Slack handoff; an error-alert workflow |
| [`docs/`](docs/) | Design records: [lab setup](docs/2026-11-30-setup-decisions.md), the payables desk's [brief](docs/2026-11-30-payables-desk-brief.md), [supplier register](docs/2026-11-30-supplier-register.md) and [build decisions](docs/2026-11-30-payables-desk-build.md) |
| `workflows/` | All 11 workflows as exported from n8n (importable; re-select the credentials and the error workflow after import) |
| `fixtures/` | Test inputs, including the bad cases: duplicates, malformed bodies, fraud patterns, race conditions, outages |
| `scripts/` | The gates as commands: start the lab, validate and deploy with read-back, run test cases, load-test, export |
| `.claude/skills/n8n-delivery-bar/` | The standard every flow is built to: 8 ordered gates, and the traps found while building here |
| `.claude/skills/` (others) | The community [n8n-skills](https://github.com/czlonkowski/n8n-skills) pack, pinned and unmodified (licence notices in `_n8n-skills-upstream/`) |

## The payables desk in numbers

On n8n 2.49.9 with SQLite on an 8 GB laptop, 30 Nov 2026:

- **102 of 102** end-to-end checks through the live webhooks, plus 8 of 8 for the two workflows that wait for real
  accounts (Claude, the mailbox, Slack), tested with pinned data and with failing credentials.
- 20 clean invoices: **0 false exceptions**. Every planted defect caught: a resent duplicate, a credit note, a foreign
  currency, a totals mismatch, a bad IBAN check digit, an IBAN-change email, an unknown supplier, an invoice 12% over a
  5% tolerance, a second rent invoice in a month, an expired agreement, a cap overrun and a missing PO.
- One invalid payment **blocks the whole run**. The signed run's pain.001 file (20 payments, EUR 11,322.60)
  **validates against the EPC pain.001.001.09 schema**, and the payments whose payee name the bank could not match
  were left out before sign-off.
- 15 of the 20 clean invoices went from receipt to the payment file with no one touching them. The other 5: 2 owner
  approvals by design, 2 payee names the bank could not match, and 1 invoice approved before its supplier's IBAN
  changed. Each invoice is answered, and decided where the rules allow, in 0.46 s (median over 33 invoices sent one at
  a time).
- Load: **2.1 invoices a second** sustained, p50 911 ms and p95 1,305 ms, 0 errors (twice the brief's peak is 1 a
  second).

## The creative desk in numbers

- Intake: 15 of 15 test cases correct; 20 identical simultaneous requests produce exactly one queued request.
- Intake latency at the expected rate: p95 308 to 768 ms over two runs (target under 1 s), 0 errors.
- Under 10 concurrent requests: p95 cut from 3.3 s to 1.8 s by not saving every successful execution.
- Worker: correct item pairing across a batch; when a Notion or Slack call fails, retries never create a second
  Notion card; after 3 failed attempts a request is marked failed and the team is alerted.

## How a flow gets built here

1. **Brief:** trigger, inputs, outputs, volume, latency, and a numbered list of everything that can go wrong, each with
   its handling.
2. **Design** from the live node schemas via [n8n-mcp](https://github.com/czlonkowski/n8n-mcp), never from memory.
3. **Static check:** strict validation, 0 errors.
4. **Deploy and read back:** every connection compared with the file; every error output confirmed wired.
5. **Behaviour:** test inputs for the good and bad cases, sent as a real caller would; the stored results read back.
6. **Load:** at twice the expected peak, with p50 and p95 latency and the error rate recorded.
7. **Export** to git.
8. **Handover:** results, cost per run and a runbook for the person who operates it.

## Run it

Needs Node 24 (n8n-mcp prefers 24.22 or later) and about 1 GB of free RAM. Installing n8n through npm takes about
15 minutes. From this folder:

```bash
npm install --prefix tools/n8n && npm install --prefix tools/mcp
node scripts/n8n.mjs start          # local n8n on http://127.0.0.1:5678 (localhost only)
node scripts/bootstrap.mjs          # owner account, API key and MCP token, written to .env (gitignored)
node scripts/smoke.mjs              # proves the whole loop works

# The payables desk: tables and API key, then the error workflow first (the others link to it)
node flows/payables-desk/setup.mjs
node scripts/deploy.mjs flows/payables-desk/error-alert.json --publish
node scripts/deploy.mjs flows/payables-desk/mock-bank.json --publish
node scripts/deploy.mjs flows/payables-desk/register.json --publish
node scripts/deploy.mjs flows/payables-desk/invoices.json --publish
node scripts/deploy.mjs flows/payables-desk/run.json --publish
node scripts/deploy.mjs flows/payables-desk/sweeper.json --publish
node scripts/deploy.mjs flows/payables-desk/extract.json      # unpublished until Claude and the mailbox are connected
node scripts/deploy.mjs flows/payables-desk/notifier.json     # unpublished until Slack is connected
node flows/payables-desk/scenarios.mjs                        # resets the desk's tables, then runs the 102 checks
node flows/payables-desk/extract-check.mjs                     # the 8 checks for extraction and the notifier

# The creative desk
node flows/creative-desk/setup.mjs
node scripts/deploy.mjs flows/creative-desk/error-alert.json
node scripts/deploy.mjs flows/creative-desk/worker.json
node scripts/deploy.mjs flows/creative-desk/intake.json --publish
node scripts/run-cases.mjs fixtures/creative-desk/intake-cases.json
node flows/creative-desk/failure-check.mjs     # every Claude, Notion and Slack call failing
node flows/creative-desk/render-check.mjs      # the Notion and Slack text, rendered by n8n

node scripts/n8n.mjs stop
```

The payables desk's schema check needs Python 3 with `lxml` (set `PYTHON` if it isn't `python3`, or `python` on
Windows) and the EPC schema; before the 10th of a month the expected-invoice check is skipped, so the suite reports
101. Both are in the runbook in [`flows/payables-desk/README.md`](flows/payables-desk/README.md#6-runbook), with the
load-test commands. The workflow sources in `flows/` hold no
instance IDs: `{{cred:<name>}}` and `{{wf:<name>}}` are resolved by name at deploy time. Connecting real accounts is the go-live
list in each flow's README.

## What is not real

The bank is a mock: a folder receives the payment files, and a table answers the payee-name check. EU VIES is not
called. Approvers are identified by a field in the request, behind one shared API key: four eyes is enforced on that
field, not on signed-in users, and Slack's signed buttons or SSO must replace it before real use (see the desk's
accepted risks). Claude, Slack, Notion and the mailbox have no credentials in the lab, so those steps were tested with pinned
data and with failing calls. Every invoice, supplier and IBAN in the test data is fictional (bank codes `999` and
`99999999`, emails at `.example` domains); the paying company's own account is the standard Greek example IBAN.

## Licence

The code and documents in this repository are under the [MIT licence](LICENSE). The `.claude/skills/` folders other than
`n8n-delivery-bar/` are the n8n-skills pack, © Romuald Członkowski under MIT, with notices for parts adapted from n8n-io/skills under Apache 2.0, in
`.claude/skills/_n8n-skills-upstream/`. n8n itself is installed from npm under its own
[Sustainable Use License](https://github.com/n8n-io/n8n/blob/master/LICENSE.md) and is not redistributed here.
