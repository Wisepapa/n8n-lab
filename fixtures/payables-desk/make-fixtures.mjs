// Writes fixtures/payables-desk/desk.json: a fictional company (Halcyon Instruments, from invoice-to-iso20022), 15
// fictional suppliers with agreements, the mock bank's account records and 34 invoices, each with the result the desk
// must give. IBANs get real ISO 13616 check digits (computed here) on made-up bank codes. Dates are tokens the test
// resolves against today: {{day:D}} (day D of this month, never after today), {{monthstart:N}}, {{monthend:N}}.
// Usage: node fixtures/payables-desk/make-fixtures.mjs
import { writeFileSync } from 'node:fs';

const mod97 = (s) => [...s].reduce((m, d) => (m * 10 + Number(d)) % 97, 0);
const iban = (cc, bban) => {
  const digits = (bban + cc + '00').replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return cc + String(98 - mod97(digits)).padStart(2, '0') + bban;
};
const gr = (n) => iban('GR', `9990001${String(n).padStart(16, '0')}`); // bank 999 (not a real Greek bank code)
const de = (n) => iban('DE', `99999999${String(n).padStart(10, '0')}`);
const cents = (n) => Math.round(n * 100) / 100;

const roles = {
  clerk: 'ap.clerk@halcyon.example', fm: 'finance.manager@halcyon.example',
  marketing: 'marketing.lead@halcyon.example', ops: 'ops.lead@halcyon.example', it: 'it.lead@halcyon.example',
};
const S = (id, name, vat, ibanValue, owner, agreement = null, extra = {}) => ({ id, legal_name: name, vat_id: vat, iban: ibanValue, phone_on_file: `+30 210 555 ${id.slice(1).padStart(4, '0')}`, payment_terms_days: 30, default_owner: roles[owner], agreement, ...extra });
const A = (id, kind, amount, tol, owner, description, extra = {}) => ({ agreement_id: id, agreement_kind: kind, amount, currency: 'EUR', tolerance_pct: tol, valid_from: '{{monthstart:-6}}', valid_to: '{{monthend:6}}', budget_owner: roles[owner], description, cost_centre: owner, ...extra });

const suppliers = [
  S('S01', 'Aegean Print Works', 'EL999000011', gr(1), 'marketing', A('AG-S01-PRINT', 'fixed', 450, 5, 'marketing', 'Monthly print retainer')),
  S('S02', 'Lykavittos Properties', 'EL999000022', gr(2), 'ops', A('AG-S02-RENT', 'fixed', 900, 0, 'ops', 'Office rent')),
  S('S03', 'Pelion Software GmbH', 'DE999000033', de(3), 'it', A('AG-S03-SAAS', 'fixed', 300, 10, 'it', 'Software subscription')),
  S('S04', 'Meltemi Logistics', 'EL999000044', gr(4), 'ops', A('AG-S04-COURIER', 'cap', 0, 0, 'ops', 'Courier, pay per use', { cap_total: 6000 })),
  S('S05', 'Ionian Office Supply', 'EL999000055', gr(5), 'ops', A('PO-2026-118', 'po', 780, 2, 'ops', 'Purchase order: desks and chairs')),
  S('S06', 'Rhodes Design Studio', 'EL999000066', gr(6), 'marketing', A('AG-S06-DESIGN', 'cap', 0, 0, 'marketing', 'Design agency, quarterly cap', { cap_total: 3000 })),
  S('S07', 'Hydra Telecom', 'EL999000077', gr(7), 'it', A('AG-S07-TEL', 'fixed', 210, 5, 'it', 'Phone and internet')),
  S('S08', 'Thessaly Energy', 'EL999000088', gr(8), 'ops', A('AG-S08-POWER', 'fixed', 380, 25, 'ops', 'Electricity (varies)')),
  S('S09', 'Olive Grove Catering', 'EL999000099', gr(9), 'ops'),
  S('S10', 'Corfu Cleaning Services', 'EL999000100', gr(10), 'ops', A('AG-S10-CLEAN', 'fixed', 600, 0, 'ops', 'Cleaning (ended last month)', { valid_from: '{{monthstart:-4}}', valid_to: '{{monthend:-1}}' })),
  S('S11', 'Patras Paper Mills', 'EL999000111', gr(11), 'ops', A('AG-S11-PAPER', 'cap', 0, 0, 'ops', 'Paper supplies', { cap_total: 2000 }), { bank_holder: 'Patras Paper Mill' }),
  S('S12', 'Delta Freight GmbH', 'DE999000122', de(12), 'ops', A('AG-S12-FREIGHT', 'cap', 0, 0, 'ops', 'Freight', { cap_total: 5000 }), { new_iban: de(912) }),
  S('S13', 'Atlas Legal', 'EL999000133', gr(13), 'ops'),
  S('S14', 'Nisyros Security', 'EL999000144', gr(14), 'ops', A('AG-S14-GUARD', 'fixed', 700, 0, 'ops', 'Security service'), { bank_holder: 'Kos Holdings' }),
  S('S15', 'Mykonos Media', 'EL999000155', gr(15), 'marketing', A('AG-S15-MEDIA', 'fixed', 300, 5, 'marketing', 'Media monitoring (no invoice yet this month)')),
];
const byId = Object.fromEntries(suppliers.map((s) => [s.id, s]));

// An invoice: subtotal and VAT rate in, totals computed (unless overridden to make them wrong on purpose).
let n = 0;
const I = (sup, sub, rate, expect, o = {}) => {
  const s = byId[sup] ?? o.supplier;
  const vat = cents(sub * rate / 100);
  const total = cents(sub + vat);
  n += 1;
  return {
    case: o.case ?? `clean ${n}`, ref: o.ref ?? `inv${n}`,
    body: {
      vat_id: s.vat_id, supplier_name: s.legal_name, invoice_number: o.number ?? `${sup ?? 'UNK'}-${String(1000 + n)}`, doc_type: o.doc_type ?? 'invoice',
      invoice_date: `{{day:${o.day ?? (n % 25) + 1}}}`, due_date: o.due_date ?? null, currency: o.currency ?? 'EUR',
      subtotal: sub, vat: o.vat ?? vat, vat_rate: rate, total: o.total ?? total, deposit: null, amount_due: o.amount_due ?? o.total ?? total,
      iban: o.iban ?? s.iban, reference: o.reference ?? null, agreement_ref: o.agreement_ref ?? null, source: 'api',
    },
    expect,
  };
};
const AUTO = { status: 'approved', reasons: [], exact: true };
const invoices = [
  I('S01', 362.90, 24, AUTO, { ref: 'S01-retainer' }),
  I('S02', 900, 0, AUTO, { ref: 'S02-rent' }),
  I('S03', 330, 0, AUTO, { case: 'clean: 10% over a fixed price with 10% tolerance (reverse-charge VAT)' }),
  I('S04', 145.16, 24, AUTO), I('S04', 193.55, 24, AUTO), I('S04', 250, 24, AUTO), I('S04', 76.61, 24, AUTO), I('S04', 338.71, 24, AUTO), I('S04', 104.84, 24, AUTO), I('S04', 120, 24, AUTO),
  I('S05', 629.03, 24, AUTO, { reference: 'PO-2026-118', agreement_ref: 'PO-2026-118' }),
  I('S06', 483.87, 24, AUTO), I('S06', 604.84, 24, AUTO), I('S06', 725.81, 24, AUTO),
  I('S08', 364.52, 24, { ...AUTO, terms_note: true, due_plus: 30 }, { case: 'clean: asks for payment in 7 days; agreed terms are 30', due_date: '{{plus:7}}', ref: 'S08-short-terms' }),
  I('S11', 250, 24, AUTO, { ref: 'S11-close-match' }),
  I('S14', 564.52, 24, AUTO, { ref: 'S14-no-match' }),
  I('S12', 540, 0, AUTO, { ref: 'S12-before-change' }),
  I('S13', 1500, 24, { status: 'awaiting_approval', reasons: ['no_agreement', 'over_threshold'], approver: roles.ops }, { case: 'clean: no agreement, over EUR 1,000: owner approves', ref: 'S13-A' }),
  I('S09', 193.55, 24, { status: 'awaiting_approval', reasons: ['no_agreement'], approver: roles.ops }, { case: 'no agreement under the threshold: still goes to its owner', ref: 'S09-no-agreement' }),

  { ...I('S01', 362.90, 24, { status: 'already_received' }, { case: 'resent duplicate', number: 'S01-1001' }), duplicate_of: 'S01-retainer' },
  I('S06', -120.97, 24, { status: 'exception', reasons: ['credit_note'] }, { case: 'credit note', doc_type: 'credit_note', reference: 'S06-1013' }),
  I('S04', 161.29, 24, { status: 'exception', reasons: ['foreign_currency'] }, { case: 'foreign currency (USD)', currency: 'USD' }),
  I('S06', 500, 24, { status: 'exception', reasons: ['totals_mismatch'] }, { case: 'totals mismatch (500 + 120 printed as 640)', vat: 120, total: 640 }),
  I('S04', 210, 24, { status: 'exception', reasons: ['iban_check_digit'] }, { case: 'bad IBAN check digit', iban: byId.S04.iban.slice(0, 2) + String((Number(byId.S04.iban.slice(2, 4)) + 1) % 100).padStart(2, '0') + byId.S04.iban.slice(4) }),
  I('S12', 610, 0, { status: 'exception', reasons: ['iban_changed'], supplier_after: 'on_hold' }, { case: 'IBAN-change email: new bank details on the invoice', iban: byId.S12.new_iban, ref: 'S12-new-iban' }),
  I('S12', 480, 0, { status: 'exception', reasons: ['supplier_on_hold'] }, { case: 'supplier on hold (after the IBAN-change email)', ref: 'S12-on-hold' }),
  I(null, 400, 24, { status: 'exception', reasons: ['unknown_supplier'] }, { case: 'unknown supplier', supplier: { vat_id: 'EL999000999', legal_name: 'Unknown Trading', iban: gr(999) } }),
  I('S07', 189.68, 24, { status: 'awaiting_approval', reasons: ['over_tolerance'], approver: roles.it }, { case: '12% over a fixed price with 5% tolerance', ref: 'S07-over' }),
  I('S02', 900, 0, { status: 'exception', reasons: ['second_invoice_this_period'] }, { case: 'second invoice this month on a fixed agreement' }),
  I('S10', 483.87, 24, { status: 'exception', reasons: ['agreement_out_of_dates'] }, { case: 'expired agreement' }),
  I('S06', 725.81, 24, { status: 'awaiting_approval', reasons: ['cap_exceeded'], approver: roles.marketing }, { case: 'cap overrun (2,250 already + 900 > 3,000)', ref: 'S06-cap' }),
  I('S05', 120, 24, { status: 'awaiting_approval', reasons: ['no_agreement'], approver: roles.ops }, { case: 'missing PO: quotes a PO number that does not exist', agreement_ref: 'PO-2026-999', ref: 'S05-missing-po' }),
  I('S13', 1200, 24, { status: 'awaiting_approval', reasons: ['no_agreement', 'over_threshold'], approver: roles.ops }, { case: 'approver never answers (escalates after 48 h)', ref: 'S13-B' }),
];

const bank = suppliers.map((s) => ({ iban: s.iban, holder_name: s.bank_holder ?? s.legal_name }))
  .concat([{ iban: byId.S12.new_iban, holder_name: byId.S12.legal_name }]);
const out = { company: { name: 'Halcyon Instruments S.A.', note: 'Fictional. All suppliers, VAT IDs, IBANs and emails are made up (bank codes 999 and 99999999 are not real).' }, roles, suppliers, bank, invoices };
writeFileSync(new URL('./desk.json', import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
console.log(`wrote fixtures/payables-desk/desk.json: ${suppliers.length} suppliers, ${invoices.length} invoices, ${bank.length} bank accounts`);
