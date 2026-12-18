// Agency (AZ) invoice spend-down. Run: node sasooness-az-invoice-check.js
//
// Confirmed combined totals (own AZ ads + Sasooness's Lead Prosper / WAGENCY AZ share):
//   Invoice #1367  Oct 1–Nov 11   $49,119.75 spent, $369.75 carried into #1381
//   Invoice #1381  Nov 12–Dec 14  $48,955.15 in the window + $369.75 carry = $49,324.90,
//                                 $574.90 carried into Whop #00000023
//   Whop #00000023 Dec 15 onward  $48,750 budget, 188-lead cap, budget left stays positive
const assert = require('assert');
const math = require('./shared/client-math');

const cents = (n) => Math.round(n * 100) / 100;
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');

// Spend is spread across the window and only crosses $48,750 on the close day.
// Dec 14 mixes own ads with a Lead Prosper share (deduct, no spend field) so a day's
// combined amount is what the Ad Spend tile adds.
const walker = {
  campaigns: [{ campaignId: 'az1', name: 'WAGENCY - AZ' }],
  spendDaily: [{ campaignId: 'az1', date: '2026-12-14', spend: 200 }],
  leadsDaily: [{ campaignId: 'az1', date: '2026-12-14', leads: 4 }],
};
const dec14Leads = [1, 2].map(() => ({ createdDate: '2026-12-14', origin: { campaignId: 'az1' } }));
const partner = math.sharedCampaignSpend(dec14Leads, walker, { floorAtSent: false, dateOf: (l) => l.createdDate });
assert.strictEqual(cents(partner.total), 100, '2 of 4 Walker leads on a $200 day is a $100 share');

const rows = [
  { date: '2026-09-30', spend: 5000 },
  { date: '2026-10-01', spend: 20000 },
  { date: '2026-11-10', spend: 20000 },
  { date: '2026-11-11', spend: 9119.75 },
  { date: '2026-11-12', spend: 20000 },
  { date: '2026-12-13', spend: 20000 },
  { date: '2026-12-14', spend: 8855.15 },
  ...partner.days.map((d) => ({ date: d.date, deduct: d.deduct })),
  { date: '2026-12-15', spend: 3000 },
  { date: '2026-12-18', spend: 2875.1 },
  { date: '2026-12-20', spend: 99999 },
];

const today = '2026-12-18';
const list = math.agencyInvoices(rows, today);
assert.strictEqual(list.length, 3);
assert.strictEqual(math.AGENCY_INVOICES.length, 3);
assert.strictEqual(math.AGENCY_INVOICES[2].leadCap, 188);

const inv1 = list[0];
assert.strictEqual(inv1.label, 'Invoice #1367');
assert.strictEqual(inv1.from, '2026-10-01');
assert.strictEqual(inv1.usedUpOn, '2026-11-11');
assert.strictEqual(cents(inv1.spent), 49119.75);
assert.strictEqual(cents(inv1.spent - inv1.budget), 369.75);
assert.strictEqual(cents(inv1.left), -369.75);
assert.strictEqual(inv1.carriedIn, 0);
assert.strictEqual(inv1.fee, 26250);
assert.strictEqual(inv1.budget, 48750);
assert.strictEqual(inv1.total, 75000);
assert.strictEqual(inv1.leadCap, null);

const inv2 = list[1];
assert.strictEqual(inv2.label, 'Invoice #1381');
assert.strictEqual(inv2.from, '2026-11-12');
assert.strictEqual(inv2.usedUpOn, '2026-12-14');
assert.strictEqual(cents(inv2.carriedIn), 369.75);
assert.strictEqual(cents(inv2.spent), 49324.9);
assert.strictEqual(cents(48955.15 + 369.75), 49324.9);
assert.strictEqual(cents(inv2.spent - inv2.budget), 574.9);
assert.strictEqual(cents(inv2.left), -574.9);
assert.strictEqual(inv2.fee, 26250);
assert.strictEqual(inv2.leadCap, null);
// Still under budget the day before it fills, so it does not close early.
const beforeClose = math.agencyInvoices(rows, '2026-12-13');
assert.strictEqual(beforeClose.length, 2);
assert.strictEqual(beforeClose[1].usedUpOn, null);
assert.ok(beforeClose[1].left > 0);
assert.strictEqual(math.agencyInvoiceFee(rows, '2026-12-14').label, 'Invoice #1381');

const inv3 = list[2];
assert.strictEqual(inv3.label, 'Whop #00000023');
assert.strictEqual(inv3.from, '2026-12-15');
assert.strictEqual(inv3.usedUpOn, null);
assert.strictEqual(inv3.leadCap, 188);
assert.strictEqual(cents(inv3.carriedIn), 574.9);
assert.strictEqual(cents(inv3.spent), cents(574.9 + 3000 + 2875.1));
assert.strictEqual(cents(inv3.left), 42300);
assert.ok(inv3.left > 0);
assert.strictEqual(inv3.fee, 26250);
assert.strictEqual(inv3.budget, 48750);
// Spend after `asOf` (Dec 20) does not draw the open invoice down.
assert.ok(inv3.left > 42000);

const note = 'of ' + money(inv3.budget) + ' · ' + inv3.label + (inv3.carriedIn > 0 ? ' · ' + money(inv3.carriedIn) + ' carried over' : '');
assert.strictEqual(note, 'of $48,750 · Whop #00000023 · $575 carried over');

const fee = math.agencyInvoiceFee(rows, today);
assert.strictEqual(fee.label, 'Whop #00000023');
assert.strictEqual(fee.fee, 26250);
assert.strictEqual(fee.leadCap, 188);
assert.strictEqual(cents(fee.left), 42300);
assert.strictEqual(math.agencyInvoiceFee(rows, '2026-09-30'), null);

const ranges = math.agencyInvoiceRanges(list, today);
assert.deepStrictEqual(ranges.map((r) => r.key), ['azinv1', 'azinv2', 'azinv3']);
assert.deepStrictEqual(ranges.map((r) => r.label), [
  '1st invoice (10/1 – 11/11)',
  '2nd invoice (11/12 – 12/14)',
  '3rd invoice (12/15 – 12/18, ongoing)',
]);
assert.deepStrictEqual(ranges.map((r) => [r.start, r.end, r.filling]), [
  ['2026-10-01', '2026-11-11', false],
  ['2026-11-12', '2026-12-14', false],
  ['2026-12-15', '2026-12-18', true],
]);

// WA presets stay invN. AZ presets stay azinvN. Neither pattern matches the other.
const waKey = /^inv(\d+)$/;
const azKey = /^azinv(\d+)$/;
for (const key of ['azinv1', 'azinv2', 'azinv3']) {
  assert.ok(azKey.test(key));
  assert.ok(!waKey.test(key));
}
for (const key of ['inv1', 'inv2', 'inv3', 'inv10']) {
  assert.ok(waKey.test(key));
  assert.ok(!azKey.test(key));
}
assert.strictEqual(ranges[2].invoice.leadCap, 188);

// Lead counts follow the invoice windows the walker produced (150 / 110 / 18).
const leadDates = []
  .concat(Array(150).fill('2026-10-15'))
  .concat(Array(110).fill('2026-11-20'))
  .concat(Array(18).fill('2026-12-16'))
  .concat(['2026-09-01']);
function leadsIn(inv, dates, asOf) {
  const end = inv.usedUpOn || asOf;
  return dates.filter((d) => d >= inv.from && d <= end).length;
}
assert.strictEqual(leadsIn(inv1, leadDates, today), 150);
assert.strictEqual(leadsIn(inv2, leadDates, today), 110);
assert.strictEqual(leadsIn(inv3, leadDates, today), 18);
assert.strictEqual(leadsIn(inv3, leadDates, today) + ' / ' + inv3.leadCap + ' target', '18 / 188 target');

// The open invoice keeps absorbing once its budget is gone. No fourth invoice is invented.
const over = math.agencyInvoices(rows.concat([{ date: '2026-12-18', spend: 80000 }]), today);
assert.strictEqual(over.length, 3);
assert.strictEqual(over[2].usedUpOn, null);
assert.ok(over[2].left < 0);

console.log('sasooness-az-invoice-check: #1367 $49,119.75 ($369.75 over); #1381 $49,324.90 ($574.90 over); Whop #00000023 left $42,300, cap 188');
