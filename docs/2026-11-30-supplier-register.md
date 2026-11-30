# Payables desk: the supplier register and agreed costs (30 Nov 2026)

**Why it exists:** without it, the desk is an invoice reader. With it, the desk becomes the control a finance team
is judged on: it pays only verified suppliers, at the verified bank account, for costs someone agreed in advance. That
covers the fraud that costs the most. Business email compromise (BEC) lost **$2,770,151,146** across **21,442**
complaints in 2024 (FBI IC3 2024 report, pp. 10 and 19). It also covers the overbilling that a totals check can't see.

## 1. Context

- The brief ([`2026-11-30-payables-desk-brief.md`](2026-11-30-payables-desk-brief.md)) holds an invoice whose IBAN
  differs from the supplier master, and has the clerk call the supplier "on the number on file". Something has to
  hold that master and that number: this register.
- [invoice-to-iso20022](https://github.com/Wisepapa/invoice-to-iso20022) checks the totals arithmetic and
  mixed-alphabet names only. It has no supplier register and no agreed prices, so this part is new.
- The brief's "PO match" becomes "agreement match". A PO is one kind of agreement.

## 2. What it is, and the one hard decision

Two tables are the single source of truth: who we pay, and what we agreed to pay them.

| Table | Holds | Why it matters |
|---|---|---|
| `suppliers` | legal name, VAT ID, **verified IBAN** with who verified it and when, the phone number on file, status (`trusted` or `on_hold`), agreed payment terms in days, the default budget owner | An invoice can be paid only to a `trusted` supplier, at this IBAN |
| `agreements` | supplier, kind (`fixed` recurring, `cap`, `po` one-off), expected amount per period, currency, tolerance %, total cap, valid from and to, cost centre, **budget owner** | The invoice must fit an active agreement, or a person decides |

**The hard decision: who may change the register.** Whoever can edit an IBAN can redirect every payment. So every
change (a new supplier, a new IBAN, a new or changed agreement) is a *pending change* that a **second person**
approves. The approver can never be the person who submitted it, and that is checked by a rule, not by trust. An IBAN
change also needs a call-back to the phone number already on file, never one taken from the email that asked for the
change.

## 3. People and scenarios (both sides)

| # | Starts it | Receives it | Branches |
|---|---|---|---|
| 1 | Clerk submits a new supplier (legal name, VAT ID, IBAN, phone, terms) | Finance manager approves, and the supplier becomes `trusted` | the same person tries to approve: refused; bad IBAN check digit: rejected at submission; malformed VAT ID: rejected |
| 2 | Supplier emails "our bank details changed" | The desk holds the supplier's invoices and asks the clerk to call the number on file | call confirms: second-person approval, then the new IBAN; no confirmed call-back: the approval is refused (422) and the supplier stays `on_hold` |
| 3 | Invoice from a supplier with a fixed monthly agreement (rent, software) | Nobody: within tolerance and threshold, it is approved by rule | a second invoice for the same month: held; 12% over a 5% tolerance: the budget owner approves |
| 4 | Invoice with no agreement | The budget owner, whatever the amount | owner rejects: the clerk tells the supplier why; owner approves: paid in the next run |
| 5 | An agreement's cap is reached (an agency's EUR 20k for Q1) | Budget owner | approve the overrun once, or raise the cap (a register change, so four eyes) |
| 6 | Agreement expired, or the invoice is dated outside its validity | Clerk sees an exception | renewal pending: held, not rejected |
| 7 | Supplier's invoice says "due in 7 days" against agreed terms of 30 | Nobody: the due date follows the agreement, and the difference is logged | |
| 8 | An expected monthly invoice hasn't arrived | Clerk gets a nudge | the supplier forgot; the contract ended without anyone telling finance |
| 9 | Payment run: the bank answers the EU payee-name check per payment (section 4) | Finance manager sees each answer before signing off | `Close Match` or `No Match`: the payment leaves the run and becomes an exception; `Verification Not Possible`: held |

## 4. Today's baseline

A small or mid-size company keeps bank details in the bank's saved payees or the accounting system, and contracts in
email and shared drives. Per invoice, the clerk opens the contract, finds the price, compares it, checks the bank
details against the last payment and decides: about 4 to 6 touches added to the 10 to 14 counted in the brief. An
IBAN change is often just retyped from the email, which is the BEC pattern the FBI counts.

**Banks now check payee names too, but not for every bulk file.** Since 9 October 2025, payment providers must offer
a payee-name check (verification of payee, VoP) on euro transfers. Its answers are "Match", "Close Match", "No Match"
and "Verification Not Possible". Under Article 5c(6) of the Instant Payments Regulation, business customers may
**opt out for multiple payment orders submitted as a package**, which is exactly what a pain.001 payment run is. The
European Payments Council's guidance to banks says that after such an opt-out "the lists of existing IBANs which have
been successfully used so far by corporate users, can still be trusted by them"
([EPC, VOP for bulk files](https://www.europeanpaymentscouncil.eu/node/27286)). That list is this register. One bank,
Deutsche Bank, reported SEPA credit-transfer VoP opt-outs of 76 to 84% from October 2025 to January 2026
([flow briefing](https://flow.db.com/files/documents/more/publications/flow-briefing/Deutsche-Bank-flow-briefing-Verification-of-Payee.pdf);
taken from a search summary, not read directly, and one bank only).

## 5. Options: where the register lives

| Option | Touches per register change | Control | Accounts needed |
|---|---|---|---|
| **A. n8n Data Tables, changed through the desk's API and a second person's approval** (chosen) | submitter: 1 submit; approver: 1 decision | four eyes enforced by a rule; a full audit trail | none to build it; Slack later, for the approval buttons |
| B. A Google Sheet that finance edits directly | 1 edit | anyone with edit access changes an IBAN alone, and the sheet's history is the only trail | a Google account |
| C. The company's accounting system as the supplier master (Xero, QuickBooks, an ERP) | in that system | as strong as that system's own controls | the company's account; for a real deployment, not the demo |

Option A for the demo. The lookups are a handful of Data Table reads in the invoice workflow, so option C can replace
them later without touching the checks.

## 6. Data and outside sources

| Source | Used for | Terms (quoted) | Status |
|---|---|---|---|
| Our own register (section 2) | every check | ours | **built** |
| EU VIES VAT check | VAT ID at onboarding only, never per invoice | official page: VIES is "a search engine (not a database)"; the answer is valid or invalid; "The European Commission cannot accept responsibility for the accuracy of the information"; "It is recommended that you keep track of your validation in case of tax control" ([Your Europe](https://europa.eu/youreurope/business/taxation/vat/check-vat-number-vies/index_en.htm)). The VIES legal disclaimer page itself did not load (a JavaScript-only page) | **not called** until the disclaimer is read; the desk checks the VAT ID's format |
| GLEIF LEI lookup | optional: the legal entity, and whether its LEI has lapsed, for larger suppliers | "provided for free"; data "under the CC0 licence"; users must "refrain from trying to circumvent technical restrictions" and must not imply GLEIF endorses them ([GLEIF terms](https://www.gleif.org/en/meta/lei-data-terms-of-use)). The rate limit, and whether a key is needed, are unconfirmed | allowed; **later**, since most small suppliers have no LEI |
| Bank VoP answer | per payment in the run | the regulation as quoted by the EPC (section 4) | **mock**, labelled as one |
| EU consolidated sanctions list | screening at onboarding | the reuse terms did not load (the download site redirected in a loop) | **later**; terms unread |

## 7. Decisions

| Pick | Confidence | Evidence | Main risk | Check that would raise it |
|---|---|---|---|---|
| Add the register (`suppliers` plus `agreements`) to the MVP | 85% | EPC bulk-file guidance; IC3 BEC losses; the brief already depends on a supplier master | a bigger MVP | build it first (done) |
| Agreement match replaces PO match; a PO is one kind of agreement | 75% | fixed and capped agreements cover recurring costs that never get a PO | fewer small companies work this way than assumed | read how 10 n8n finance templates and a sample of AP job descriptions handle recurring costs |
| Four eyes on every register change, with approver ≠ submitter enforced | 90% | an editable IBAN is the attack; the EPC treats the payer's own IBAN list as the trusted source | slower onboarding | test: the same person submits and approves, and is refused (passes) |
| Approve automatically only when the invoice fits an agreement **and** is under the threshold | 80% | the agreement is a prior human decision on that cost | a tolerance set too wide | tests at the edge: inside, at and past the tolerance |
| The bank answers VoP per payment; anything but `Match` leaves the run before sign-off | 75% | the regulation's four answers (EPC) | real banks' bulk VoP channels differ (EPC: banks "may decide how to offer these") | read one bank's bulk-VoP file specification |
| VIES at onboarding only, after reading its disclaimer | blocked | the disclaimer page did not load | | read it in a browser |

## 8. As built (30 Nov 2026)

The build follows this paper, with these differences (reasons in
[`2026-11-30-payables-desk-build.md`](2026-11-30-payables-desk-build.md)):
- **Approvals** are a decision endpoint on the desk's API (`pd-register-decision`), not a Slack "send and wait".
  Slack buttons will call the same endpoint once Slack is connected.
- **Lookups** are Data Table reads inside the invoice workflow, not a separate sub-workflow.
- **VAT IDs** get a format check; VIES is not called.
- The expected-invoice nudge starts on **day 10** of the month (a desk setting).
- A new supplier exists only as a pending change until it is approved, so suppliers are either `trusted` or
  `on_hold`; no separate `onboarding` status was needed.
- **Not built yet:** the "make this an agreement" offer after an approval, the LEI lookup, sanctions screening, and
  national registries.

## Sources

- FBI IC3, *2024 Internet Crime Report*, pp. 10 and 19 (BEC: 21,442 complaints, $2,770,151,146 adjusted losses),
  read from the PDF: https://www.ic3.gov/AnnualReport/Reports/2024_IC3Report.pdf
- European Payments Council, "Clarifications about the provision of VOP-services for bulk files", read directly:
  https://www.europeanpaymentscouncil.eu/node/27286 (quotes Art. 5c(6) of Regulation (EU) 2024/886; EUR-Lex refused
  scripted downloads, so the regulation text was not read directly)
- Your Europe, "Check a VAT number (VIES)" (page last checked 18/06/2026):
  https://europa.eu/youreurope/business/taxation/vat/check-vat-number-vies/index_en.htm
- GLEIF, LEI Data Terms of Use: https://www.gleif.org/en/meta/lei-data-terms-of-use; GLEIF API:
  https://www.gleif.org/en/lei-data/gleif-api
- Deutsche Bank, flow briefing on VoP (opt-out figures, via a search summary only):
  https://flow.db.com/files/documents/more/publications/flow-briefing/Deutsche-Bank-flow-briefing-Verification-of-Payee.pdf
