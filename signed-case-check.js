// Ruy's current cycle counts every lead from Dec 8, 2026, with no 50-lead cap,
// and signed cases move toward 7. Blank pack_leads / price_per_lead / cap
// (Ruy and J Fine) must not produce NaN, $0 revenue, or a pack-cap alert.
const assert = require('assert');
const packConfig = require('./shared/pack-config');
const dealSheets = require('./deal-sheets');
const clientDetails = require('./client-details');
const billing = require('./billing');

function lead(date, i, status) {
  return {
    createdDate: date,
    email: 'p' + i + '@example.com',
    name: 'Lead ' + i,
    phone: String(2000000000 + i),
    status: status || 'Reviewing',
  };
}
function assertFiniteTree(value, label) {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    assert.ok(isFinite(value), label + ' is not finite: ' + value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertFiniteTree(item, label + '[' + i + ']'));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertFiniteTree(v, label + '.' + k);
  }
}

const prior = Array.from({ length: 55 }, (_, i) => lead('2026-11-' + String((i % 27) + 1).padStart(2, '0'), i, i < 4 ? 'Signed' : 'Reviewing'));
const cycle = Array.from({ length: 60 }, (_, i) => lead(i < 9 ? '2026-12-08' : '2026-12-17', 100 + i, i < 3 ? 'Signed' : 'Reviewing'));
const leads = prior.concat(cycle);

const all = packConfig.ruyFigures(leads, { start: null, end: null });
assert.strictEqual(all.cycleLeads, 60, 'cycle counts past 50');
assert.strictEqual(all.priorLeads, 55);
assert.strictEqual(all.priorBilled, 50, 'only the closed pack is billed at $500');
assert.strictEqual(all.priorRevenue, 50 * 500);
assert.strictEqual(all.cycleSigned, 3);
assert.strictEqual(all.signedGoal, 7);
assert.strictEqual(all.remainingCases, 4);
assert.strictEqual(all.goalReached, false);
assert.strictEqual(all.orderIncluded, true);
assert.strictEqual(all.revenue, 50 * 500 + 25000, 'order is $25,000, not the $25,750 card charge and not $0');
assert.ok(Math.abs(all.budgetLeft - 25000 * 4 / 7) < 1e-9);
assert.strictEqual(all.pricePerLead, null);
assert.ok(!all.revenueNote.includes('NaN'));
assertFiniteTree(all, 'all');

const day = packConfig.ruyFigures(leads, { start: '2026-12-17', end: '2026-12-17' });
assert.strictEqual(day.cycleLeads, 60, 'the contract count stays uncapped inside a one-day range');
assert.strictEqual(day.cycleLeadsInRange, 51, 'that day itself is not sliced at 50');
assert.strictEqual(day.revenue, null, 'a cycle day other than the paid date does not drop revenue to $0');
assert.strictEqual(day.orderOutsideRange, true);
assert.ok(day.revenueNote.includes('25,000'));
assert.ok(day.revenueNote.includes('2026-12-08'));

const december = packConfig.ruyFigures(leads, { start: '2026-12-01', end: '2026-12-31' });
assert.strictEqual(december.revenue, 25000);
assert.strictEqual(december.cycleLeadsInRange, 60);

const line = packConfig.ruyPackLine(leads);
assert.strictEqual(line.mode, 'signed-cases');
assert.strictEqual(line.purchased, null);
assert.strictEqual(line.leadCount, 60);
assert.strictEqual(line.signed, 3);
assert.strictEqual(line.signedGoal, 7);
assert.strictEqual(line.remaining, 4);
assert.strictEqual(line.renewal, false, '4 cases left must not raise the 14-lead renewal warning');
assert.strictEqual(line.complete, false);
assert.strictEqual(line.pricePerLead, null);
assert.ok(!/pack running out|50-lead|leads remaining/i.test(line.renewalWhy + line.history));
const shown = packConfig.signedCaseDisplay(line);
assert.strictEqual(shown.title, 'Signed cases: 3 / 7');
assert.strictEqual(shown.remainingLabel, '4 still needed');
assert.strictEqual(shown.leadsLabel, '60 leads · no cap');
assert.strictEqual(shown.barPercent, 43);
assert.strictEqual(shown.alert, '');
assert.strictEqual(shown.renewal, false);

assert.strictEqual(packConfig.barPercent(3, 7), 43);
assert.strictEqual(packConfig.barPercent(3, null), null);
assert.strictEqual(packConfig.barPercent(3, 0), null);
assert.strictEqual(packConfig.barPercent(null, 7), null);
assert.strictEqual(packConfig.barPercent(9, 7), 100);

const ruyRow = dealSheets.detailRecord({
  client_key: 'ruy', pack_leads: '', price_per_lead: '', cap: '', cap_period: '',
  amount_paid: '$25,750', paid_date: '2026-12-08',
});
assert.strictEqual(ruyRow.fields.packLeads, null);
assert.strictEqual(ruyRow.fields.pricePerLead, null);
assert.strictEqual(ruyRow.fields.cap, null);
assert.strictEqual(ruyRow.fields.uncapped, true);
assert.strictEqual(ruyRow.fields.amountPaid, 25750);
assertFiniteTree(ruyRow.fields, 'ruy fields');

const jfineRow = dealSheets.detailRecord({
  client_key: 'jfine', pack_leads: '', price_per_lead: '', cap: '', cap_period: '',
  amount_paid: '$19,100', paid_date: '2026-12-09',
});
assert.strictEqual(jfineRow.fields.uncapped, true);
assert.strictEqual(jfineRow.fields.packLeads, null);
assert.strictEqual(jfineRow.fields.pricePerLead, null);
assert.strictEqual(jfineRow.fields.cap, null);
assert.strictEqual(jfineRow.fields.amountPaid, 19100);
assert.strictEqual(jfineRow.fields.signedGoal, 6);
const jfine = packConfig.signedCaseView(jfineRow.fields, { leads: 90, signed: 2 }, packConfig.jfine.signedGoal);
assert.strictEqual(jfine.signedGoal, 6);
assert.strictEqual(jfine.progress, 2 / 6);
assert.strictEqual(jfine.renewal, false);
assert.strictEqual(jfine.complete, false);
assert.strictEqual(jfine.pricePerLead, null);
assert.strictEqual(jfine.purchased, null);
assert.strictEqual(jfine.leadCount, 90);
assert.strictEqual(jfine.orderAmount, 19100);
assert.strictEqual(packConfig.signedCaseDisplay(jfine).barPercent, 33);
assert.strictEqual(packConfig.signedCaseDisplay(jfine).title, 'Signed cases: 2 / 6');
assert.strictEqual(packConfig.signedCaseDisplay(jfine).leadsLabel, '90 leads · no cap');
assert.ok(!Object.values(jfine).some((v) => typeof v === 'number' && !isFinite(v)));

const bryanRow = dealSheets.detailRecord({
  client_key: 'bryan', pack_leads: '100', price_per_lead: '$350', cap: '',
});
assert.strictEqual(bryanRow.fields.uncapped, false);
assert.strictEqual(bryanRow.fields.cap, 100);
assert.strictEqual(bryanRow.fields.pricePerLead, 350);

const terms = clientDetails.parseCurrentTerms([
  '## Current terms',
  '* 7 signed cases',
  '* $25,750 paid December 8, 2026',
  '',
  '## History',
  '* 50 leads at $500',
].join('\n'));
assert.strictEqual(terms.fields.signedGoal, 7);
assert.strictEqual(terms.fields.packLeads, null);
assert.strictEqual(terms.fields.pricePerLead, null);
assert.strictEqual(terms.fields.cap, null);

const stillPriced = clientDetails.parseCurrentTerms([
  '## Current terms',
  '* 50 leads at $500',
].join('\n'));
assert.strictEqual(stillPriced.fields.packLeads, 50);
assert.strictEqual(stillPriced.fields.pricePerLead, 500);

const billed = billing.billingFor(['ruy']);
assert.ok(Array.isArray(billed.lines));
assert.ok(billed.lines.every((l) => l.mode !== 'signed-cases' || (l.renewal === false && l.purchased == null)));

const { _build } = require('./client-sheet-sync');
const sheets = _build.ruySheets({ leads, walker: { spendDaily: [], leadsDaily: [], campaigns: [] } });
const revenueRow = sheets.overview.rows.find((r) => r[0] === 'Revenue');
const signedRow = sheets.overview.rows.find((r) => r[0] === 'Signed Cases');
assert.ok(revenueRow, 'revenue row');
assert.ok(!revenueRow.some((cell) => String(cell).includes('NaN')));
assert.ok(String(revenueRow[3]).includes('50,000') || String(revenueRow[3]).includes('50000'), 'all-time revenue keeps the order: ' + revenueRow[3]);
assert.notStrictEqual(revenueRow[3], '$0.00');
assert.strictEqual(signedRow[3], '3 / 7');
assert.ok(sheets.overview.rows.find((r) => r[0] === 'Total Leads')[1] >= 60);

const fs = require('fs');
const vm = require('vm');
function fakeDocument() {
  const els = {};
  return {
    getElementById(id) {
      if (!els[id]) els[id] = { id, hidden: true, innerHTML: '' };
      return els[id];
    },
  };
}
function loadBrowser(names) {
  const document = fakeDocument();
  const context = { document };
  context.window = context;
  context.self = context;
  vm.createContext(context);
  for (const name of names) vm.runInContext(fs.readFileSync(name, 'utf8'), context);
  return context;
}
const packPage = loadBrowser(['shared/pack-config.js', 'shared/pack-panel.js']);
packPage.document.getElementById('pack-panel');
packPage.document.getElementById('pack-body');
packPage.LoudrPack.render({ lines: [line] });
const ruyHtml = packPage.document.getElementById('pack-body').innerHTML;
assert.ok(ruyHtml.includes('3 / 7'), ruyHtml);
assert.ok(ruyHtml.includes('>60<') || ruyHtml.includes('>60</'), ruyHtml);
assert.ok(ruyHtml.includes('width:43%'), ruyHtml);
assert.ok(!ruyHtml.includes('NaN'), ruyHtml);
assert.ok(!/Renewal due|Renewal approaching|leads remaining/i.test(ruyHtml), ruyHtml);
assert.ok(packPage.document.getElementById('pack-panel').hidden === false);

const jfineLine = Object.assign({ key: 'jfine', label: 'J Fine' }, jfine);
packPage.LoudrPack.render({ lines: [jfineLine] });
const jfineHtml = packPage.document.getElementById('pack-body').innerHTML;
assert.ok(jfineHtml.includes('90'), jfineHtml);
assert.ok(jfineHtml.includes('19,100'), jfineHtml);
assert.ok(jfineHtml.includes('2 / 6'), jfineHtml);
assert.ok(jfineHtml.includes('pack-bar'), jfineHtml);
assert.ok(!jfineHtml.includes('NaN'), jfineHtml);
assert.ok(!/Renewal due|Renewal approaching/i.test(jfineHtml), jfineHtml);

const detailsPage = loadBrowser(['shared/pack-config.js', 'shared/client-details-panel.js']);
detailsPage.document.getElementById('client-details');
detailsPage.document.getElementById('client-details-body');
detailsPage.LoudrDetails.render({
  connected: true,
  source: 'sheet',
  clients: [ruyRow, jfineRow],
});
const detailsHtml = detailsPage.document.getElementById('client-details-body').innerHTML;
assert.ok(detailsHtml.includes('7 signed cases'), detailsHtml);
assert.ok(detailsHtml.includes('6 signed cases'), detailsHtml);
assert.ok(detailsHtml.includes('No lead cap') || detailsHtml.includes('no lead cap'), detailsHtml);
assert.ok(detailsHtml.includes('$25,750'), detailsHtml);
assert.ok(detailsHtml.includes('$19,100'), detailsHtml);
assert.ok(!/75 leads|72 leads|\$265/.test(detailsHtml), detailsHtml);
assert.ok(detailsHtml.includes('Not priced per lead'), detailsHtml);
assert.ok(!detailsHtml.includes('NaN'), detailsHtml);
assert.ok(!detailsHtml.includes('Infinity'), detailsHtml);

console.log('signed-case-check ok');
