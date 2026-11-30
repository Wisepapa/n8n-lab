# Payables desk: the brief (30 Nov 2026)

**What it is:** n8n as the whole accounts-payable back office of a small or mid-size company, from the supplier's
invoice to the bank's payment file, built to the lab's delivery gates. The supplier register it checks against is
specified in [`2026-11-30-supplier-register.md`](2026-11-30-supplier-register.md); what was built, and how it differs
from this brief, is in [`2026-11-30-payables-desk-build.md`](2026-11-30-payables-desk-build.md).

## 1. Why accounts payable

- **Every company pays supplier invoices, and most of the work is still manual:** 10 to 14 touches per invoice
  (section 3). It is also where money leaves the company, so a wrong answer costs real money.
- **It is rare in the n8n community.** n8n's template library holds 102 finance templates (137k views) against 316
  for marketing (1.8M views), 274 for sales and CRM, and 108 for support (n8n-mcp `search_templates`, four queries per
  area, deduplicated, 30 Nov 2026). A finance flow with real controls is the less common thing to show.
- It reuses the rules of [invoice-to-iso20022](https://github.com/Wisepapa/invoice-to-iso20022), a Python project
  with an extraction eval, IBAN check digits and a pain.001 credit-transfer builder.

**The one decision that makes it hard: money moves.** Every check that can be deterministic is deterministic (IBAN
check digits, totals, duplicates, the bank file's schema). The model only extracts, and a person signs every payment
run.

## 2. People and scenarios (both sides)

| # | Starts it | Receives it | Branches it must survive | In the MVP |
|---|---|---|---|---|
| 1 | Supplier emails a PDF invoice | AP clerk, who sees only exceptions | resent duplicate; credit note instead of invoice; foreign currency; scanned image, not text | yes |
| 2 | Supplier changes bank details by email | Desk holds the invoice; clerk calls the supplier on the number on file | **IBAN-change fraud** (business email compromise): a new IBAN is never paid automatically | yes |
| 3 | Desk asks the budget owner to approve (over a threshold) | Budget owner, one tap | owner on holiday: escalates after 48 h; rejects: supplier told why | yes |
| 4 | Finance manager opens the weekly payment run | Bank receives one ISO 20022 pain.001 file | one payment fails validation: run blocked, never half-sent | yes |
| 5 | Bank sends the statement (camt.053) | Desk marks invoices paid, emails remittance advice | payment returned or rejected: back to exceptions; amount differs: exception | later |
| 6 | Supplier asks "when do I get paid?" | An AI agent answers from the ledger, read-only | unknown invoice number; someone else's invoice: refuses | later |
| 7 | Accountant, month-end | Ledger export plus audit trail (who approved what, when) | late invoice for a closed month | later (the audit trail is built) |
| 8 | CFO, Monday | KPI digest: cost and days per invoice, exception and straight-through rates against best-in-class | a week with no invoices | later |

## 3. Today's baseline

Per invoice, manual AP: open email → download PDF → type about 10 fields into the ledger or sheet → check the PO →
email the approver → chase → log in to the bank → key the payment (IBAN, amount, reference) → later tick it off the
statement = **10 to 14 manual touches**.

Benchmarks (Ardent Partners 2025, via vendor summaries; the primary report was not found): on average **$9.40 to
$12.88 and 9 to 17 days per invoice**; best-in-class **$2.78 and 3.1 days**, 9% exceptions, 49% straight-through
([WEX](https://www.wexinc.com/resources/blog/what-does-it-cost-to-process-an-invoice-ap-benchmarks-every-finance-team-should-know/),
[Tipalti](https://tipalti.com/resources/learn/cost-per-invoice/),
[Corpay](https://www.corpay.com/resources/blog/ap-team-productivity-benchmarks),
[Tungsten Automation](https://www.tungstenautomation.com/learn/blog/ai-in-accounts-payable-metrics-that-matter)).

**Target, human touches per invoice:** 0 when every check passes and the invoice fits an agreement under the
approval threshold; 1 (an approval) above it; 1 a week for the payment run sign-off. The clerk touches exceptions
only.

## 4. Data

| Data | Source | Status |
|---|---|---|
| Invoices | A synthetic set of 34 submissions (33 invoices and one resend) for a fictional company, with planted defects (`fixtures/payables-desk/`) | built |
| IBAN check | ISO 13616 mod-97, computed | built; no rights issue |
| VAT ID check | EU VIES public service | not called: its legal disclaimer is unread. VAT IDs get a format check |
| ISO 20022 pain.001 schema | The EPC's implementation guidelines (EPC132-08) | not copied into this repository: the tests read the schema from a local checkout of invoice-to-iso20022 |
| Bank | None: a folder stands in for the bank's file channel, and a mock answers the payee-name check | **mock**, labelled as one in every workflow |
| Slack, Claude, mailbox | The operating company's accounts | connected at go-live; until then, tested with pinned data |

## 5. Decisions

| Pick | Confidence | Evidence | Main risk | Check that would raise it |
|---|---|---|---|---|
| MVP = scenarios 1 to 4 plus the supplier register | 75% | the hard core of AP: intake, controls, approval, payment | reconciliation and the supplier agent wait | walk the MVP with 20 clean invoices and the planted defects (done: see the build record) |
| Measure the desk on Ardent's four metrics | 80% | the industry's own yardstick | secondary sources disagree on the averages | find the primary Ardent report |
| The model only extracts; every money decision is a rule or a person | 90% | invoice-to-iso20022's eval showed model reading errors that check digits caught | none found | none needed |

## 6. MVP specification

**Register first.** A `suppliers` table (verified IBAN, phone on file, status) and an `agreements` table (fixed, cap
or PO; expected amount, tolerance, validity, budget owner). Both change only through a pending change that a second
person approves; the approver must not be the submitter.

**Invoice flow.** Supplier invoice in (email trigger and an n8n upload form) → Claude extracts to a schema →
deterministic checks:
- IBAN mod-97; line and VAT totals; duplicate supplier plus invoice number;
- the supplier is `trusted`, and the IBAN equals the register's verified IBAN, **otherwise the invoice is held and
  never paid**;
- agreement match: active, inside its validity, within tolerance and cap, one invoice per period for fixed
  agreements; the due date follows the agreed payment terms.

An invoice that fits an agreement **and** is under the threshold is approved automatically; anything else goes to
the agreement's budget owner, with escalation after 48 hours.

**Payment run.** Weekly: one ISO 20022 pain.001 file; the bank's payee-name (VoP) answer shown per payment; a
`No Match` leaves the run before sign-off; a person signs off; all or nothing. The file lands in a folder that stands
in for the bank. Every state change is recorded for the audit trail.

**Constraints.** No Code node without a `Why Code:` note (pain.001 XML qualifies: n8n has no native node for it).
Claude, Slack and the mailbox have no credentials yet, so those parts are tested with pinned data and failure checks.
VIES is mocked.

**Test inputs (gate 5) must include at least:** 20 clean invoices, a resent duplicate, a credit note, a
foreign-currency invoice, a totals mismatch, a bad IBAN check digit, an IBAN-change email, a missing PO, an approver
who never answers, and a payment run with one invalid payment. For the register: an unknown supplier, a supplier on
hold, the same person submitting and approving an IBAN change (refused), an invoice 12% over a 5% tolerance, a second
invoice for the same month on a fixed agreement, an expired agreement, a cap overrun, an invoice with no agreement
under the threshold (it still goes to its owner), shorter payment terms than agreed, an expected invoice that never
arrives, and a `No Match` from the mock bank. Report the four Ardent metrics (cost and days per invoice, exception
rate, straight-through rate) from the test run.
