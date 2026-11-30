# Payables desk: build decisions and results (30 Nov 2026)

**Summary:** a working, measured accounts-payable desk in n8n, through all 8 delivery-bar gates. Brief:
[`2026-11-30-payables-desk-brief.md`](2026-11-30-payables-desk-brief.md); supplier register:
[`2026-11-30-supplier-register.md`](2026-11-30-supplier-register.md). Results, metrics, risks and runbook:
[`flows/payables-desk/README.md`](../flows/payables-desk/README.md).

## Results in one paragraph

8 workflows (186 nodes, plus a sticky note in each), 6 of them published on the lab instance; strict validation with 0 errors; **102 of 102**
end-to-end checks through the live webhooks, plus 8 of 8 for the two workflows that wait for accounts. All 20 clean
invoices passed with 0 false exceptions, and every planted defect was caught. One invalid payment blocked a whole run;
the signed run's pain.001 file (20 payments, EUR 11,322.60) validates against the EPC pain.001.001.09 schema. Load:
2.1 invoices a second at p50 911 ms with 0 errors (twice the brief's peak is 1 a second).

## Decisions made while building

| # | Decision | Why | Revisit when |
|---|---|---|---|
| 1 | Approvals are a state in the invoice table plus a decision endpoint (`pd-approval`), not a Slack "send and wait" | Survives restarts; no executions left waiting 48 hours; escalation becomes an hourly query; testable without Slack. Slack buttons will call the same endpoint | Slack is connected |
| 2 | Every message goes through an outbox table; one notifier sends them | A Slack outage never stops an invoice or a run, and the desk could be published before Slack was connected | — |
| 3 | A PO counts like a cap: its total billed, with tolerance, not each invoice alone | Writing the test inputs showed that a PO billed twice passed. The rule is fixed (reason `po_exceeded`), but the test set has no invoice that bills a PO twice yet | Add that test input |
| 4 | The run pays the **register's** IBAN, never the invoice's, and leaves out anything that isn't a VoP `Match` before sign-off | The register is the trusted source (EPC guidance, quoted in the register paper) | A real bank's VoP channel is chosen |
| 5 | Reply once the invoice (and any supplier hold) is stored; write the audit row and the message after | Measured: p50 from 1,321 to 911 ms, throughput from 1.3 to 2.1 a second. The hold stays before the reply, so a second invoice can't slip through | — |
| 6 | Past-invoice reads are bounded to the matched agreement | Before this, each read grew with the supplier's history (seen in the load test) | Long-lived caps: keep a running total |
| 7 | Extraction uses Claude Opus 5.5 at low effort, copying only what is printed | A misread field costs more than the model does: about $0.02 an invoice (an estimate). Every field it reads is still checked by a rule or against the register | After the first 10 real invoices (measured tokens and accuracy) |
| 8 | n8n's file nodes are limited to `bank-mock/` (`N8N_RESTRICT_FILE_ACCESS_TO` in `scripts/n8n.mjs`) | The only folder the desk writes to. Writing there was tested; refusal of other folders was not | — |
| 9 | The EPC schema is read from a local checkout of [invoice-to-iso20022](https://github.com/Wisepapa/invoice-to-iso20022), never copied here | Its reuse terms have not been read for this repository | The terms are read |
| 10 | Workflows are generated from `flows/payables-desk/build.mjs` | Auth, retries, error routes and check expressions are defined once across 8 workflows; the generator refuses broken wiring and a `}}` inside an expression | — |
| 11 | Workflow notes name roles, never people | They are read by the client's operators | — |
| 12 | The notifier sends a message for a person to #payables, naming them, and an alert addressed to a channel to that channel | A review found that alerts for #ops-alerts were posted to #payables; now tested (`extract-check.mjs`) | — |

## Open items (each needs the account owner's decision)

Connect Slack and move approvals to signed Slack buttons; connect Anthropic and measure 10 real PDFs; connect the
mailbox; read the VIES disclaimer; split the single desk key by role; choose a bank channel.

## Sources

- European Payments Council, VOP for bulk files: https://www.europeanpaymentscouncil.eu/node/27286
- Ardent Partners 2025 benchmarks via vendor summaries: see the brief, section 3
- Claude Opus 5.5 list prices ($4 and $20 per million tokens): Anthropic's Claude API model reference, read on
  3 Nov 2026
- EPC132-08 SCT C2PSP Implementation Guidelines 2025 V1.0, schema `pain.001.001.09.xsd` (downloaded by
  invoice-to-iso20022's setup)
