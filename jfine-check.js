// J Fine Law: private pack tracker, test-lead exclusion, 6-signed-case goal
// with blank pack/PPL, and the PA spend split with KM Law.
// Run: node jfine-check.js
const assert = require('assert');
const fs = require('fs');
const jfine = require('./jfine');
const packConfig = require('./shared/pack-config');
const math = require('./shared/client-math');
const dealSheets = require('./deal-sheets');
const clientDetails = require('./client-details');

const pack01 = [
  'PACK 01  |  1 leads  |  12/22 – open  |  J Fine  |  Personal injury – PA',
  'Pack ID prefix P01- lives in column A.',
  'THIS PACK · NEW,,CONTACTED,QUALIFIED,SIGNED,NOT QUALIFIED,REMAINING TO WORK (NEW)',
  '1,,0,0,0,0,1 of 1 still New',
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P01-001,12/23/2026,Jade TEST,(610) 931-3172,,,New,,Email: jadeltest@gmail.com',
  'P01-002,12/24/2026,Joyboy Medialoudr,(610) 555-0100,PA,PI,New,,Email: joyboy@example.com',
  'P01-003,12/24/2026,Real Lead,(610) 555-0199,PA,PI,Signed,,Email: real.lead@example.com',
  'P01-004,12/25/2026,Client Status,(610) 555-0188,PA,PI,Client,,',
  'P01-005,12/25/2026,,,,,,',
  'P01-006,12/26/2026,Moved Source,(610) 555-0177,PA,PI,New,,Moved to Pack 02 as P02-001',
].join('\n');

assert.strictEqual(jfine.PACK_DOC_ID, '1NvjpvWARTYca8AuoMX9PTc4aHpw6nXmWdJVvrpjVBl8');
assert.deepStrictEqual(jfine.KNOWN_PACKS.map((t) => t.gid), ['972045308']);
assert.strictEqual(jfine.findPackHeader(require('./csv-utils').parseCSVRows(pack01)), 4);

const parsed = jfine.parsePackCsv(pack01, { gid: '972045308', name: 'Pack 01 - Dec26' });
assert.ok(parsed.some((l) => l.name === 'Jade TEST' && l.test), 'Jade TEST is marked test');
assert.ok(parsed.some((l) => l.name === 'Joyboy Medialoudr' && l.test), 'Joyboy Medialoudr is marked test');
const live = jfine.dedupePackLeads(parsed.filter((l) => !l.test));
assert.deepStrictEqual(live.map((l) => l.leadId).sort(), ['P01-003', 'P01-004', 'P01-006']);
assert.strictEqual(live.find((l) => l.leadId === 'P01-003').status, 'Signed');
assert.strictEqual(live.find((l) => l.leadId === 'P01-004').status, 'Signed', 'Client counts as signed');
assert.ok(!live.some((l) => /jade test/i.test(l.name)));

const onlyTest = jfine.dedupePackLeads(jfine.parsePackCsv([
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P01-001,12/23/2026,Jade TEST,(610) 931-3172,,,New,,Email: jadeltest@gmail.com',
].join('\n'), { name: 'Pack 01 - Dec26' }).filter((l) => !l.test));
assert.strictEqual(onlyTest.length, 0, 'live real lead count is 0 while only Jade TEST is on the sheet');

const tagged = jfine.assignPackInvoices(live.filter((l) => l.leadId !== 'P01-006'));
assert.strictEqual(tagged[0].invoice, 1);
const figures = packConfig.jfineFigures(tagged, { start: null, end: null });
assert.strictEqual(figures.signedGoal, 6);
assert.strictEqual(figures.pricePerLead, null);
assert.strictEqual(figures.cycleSigned, 2);
assert.strictEqual(figures.remainingCases, 4);
assert.strictEqual(figures.orderAmount, 19100);
assert.strictEqual(figures.revenue, 19100);
assert.ok(Math.abs(figures.budgetLeft - 19100 * 4 / 6) < 1e-9);

const line = packConfig.jfinePackLine(tagged);
assert.strictEqual(line.mode, 'signed-cases');
assert.strictEqual(line.purchased, null);
assert.strictEqual(line.pricePerLead, null);
assert.strictEqual(line.signedGoal, 6);
assert.strictEqual(packConfig.signedCaseDisplay(line).title, 'Signed cases: 2 / 6');
assert.strictEqual(packConfig.signedCaseDisplay(line).leadsLabel, '2 leads · no cap');

function member(n, date, signed) {
  return {
    leadId: 'P01-' + String(n).padStart(3, '0'), pack: 'Pack 01 - Dec26', createdDate: date,
    name: 'Lead ' + n, email: 'l' + n + '@example.com', phone: String(6105551000 + n),
    status: signed ? 'Signed' : 'Reviewing', note: '',
  };
}
const six = [];
for (let n = 1; n <= 6; n++) six.push(member(n, '2026-12-' + String(20 + n).padStart(2, '0'), true));
six.push(member(7, '2026-12-28', false));
const rolled = packConfig.jfineInvoiceSummary(jfine.assignPackInvoices(six));
assert.deepStrictEqual(rolled.map((s) => s.number), [1, 2]);
assert.strictEqual(rolled[0].signed, 6);
assert.strictEqual(rolled[0].leads, 6);
assert.strictEqual(rolled[1].leads, 1);
assert.strictEqual(rolled[1].label, '2nd Invoice');
assert.strictEqual(packConfig.ruyInvoiceGroupSelector(), 'optgroup[data-invoices]');

function packMember(pack, n, date, signed) {
  return {
    leadId: 'P' + String(pack).padStart(2, '0') + '-' + String(n).padStart(3, '0'),
    pack: 'Pack 0' + pack, createdDate: date,
    name: 'Lead ' + pack + '-' + n, email: 'p' + pack + 'l' + n + '@example.com',
    phone: String(6105552000 + pack * 100 + n),
    status: signed ? 'Signed' : 'Reviewing', note: '',
  };
}
const overflowPack1 = [];
for (let n = 1; n <= 10; n++) overflowPack1.push(packMember(1, n, '2026-12-' + String(20 + Math.min(n, 8)).padStart(2, '0'), n <= 3));
const overflowPack2 = [packMember(2, 1, '2026-12-28', false), packMember(2, 2, '2026-12-29', false)];
const overflowTagged = jfine.assignPackInvoices(overflowPack1.concat(overflowPack2));
const overflowSummary = packConfig.jfineInvoiceSummary(overflowTagged);
assert.deepStrictEqual(overflowSummary.map((s) => s.label), ['1st Invoice']);
assert.strictEqual(overflowSummary[0].leads, 12, 'Pack 02 stays on the 1st Invoice while Pack 01 has fewer than 6 signed cases');
assert.strictEqual(overflowSummary[0].signed, 3);
assert.ok(overflowTagged.every((l) => l.invoice === 1));
assert.strictEqual(packConfig.jfineFigures(overflowTagged, { start: null, end: null }).invoice, 1);
assert.strictEqual(packConfig.jfineFigures(overflowTagged, { start: null, end: null }).cycleLeads, 12);
assert.strictEqual(packConfig.jfineFigures(overflowTagged, { start: null, end: null }).remainingCases, 3);

const sixthOnPack2 = overflowPack1.concat([
  packMember(2, 1, '2026-12-28', true),
  packMember(2, 2, '2026-12-28', true),
  packMember(2, 3, '2026-12-29', true),
  packMember(2, 4, '2026-12-30', false),
]);
const sixthSummary = packConfig.jfineInvoiceSummary(jfine.assignPackInvoices(sixthOnPack2));
assert.deepStrictEqual(sixthSummary.map((s) => s.number), [1, 2]);
assert.strictEqual(sixthSummary[0].signed, 6);
assert.strictEqual(sixthSummary[0].leads, 13);
assert.strictEqual(sixthSummary[1].leads, 1);
assert.strictEqual(sixthSummary[1].label, '2nd Invoice');

const jfineRow = dealSheets.detailRecord({
  client_key: 'jfine', pack_leads: '75', price_per_lead: '265', cap: '72', cap_period: '',
  amount_paid: '$19,100', paid_date: '2026-12-09',
  current_terms_raw: '75 leads at $265. Later 72 leads at $265. Switched to signed case model.',
});
assert.strictEqual(jfineRow.fields.packLeads, null);
assert.strictEqual(jfineRow.fields.pricePerLead, null);
assert.strictEqual(jfineRow.fields.cap, null);
assert.strictEqual(jfineRow.fields.uncapped, true);
assert.strictEqual(jfineRow.fields.signedGoal, 6);
assert.strictEqual(jfineRow.fields.amountPaid, 19100);

const oldTerms = clientDetails.parseCurrentTerms([
  'Starting terms (from the signed proposal, 2026-11-26)',
  'Deal: 75 leads at $265 (Pennsylvania), $19,875 total',
  'State(s): Pennsylvania',
  '',
  'Change log',
  '| 2026-12-10 | Jeremiah | Buy size | 75 leads at $265 | 72 leads at $265 |',
  '| 2026-12-17 | Mason | Onboarding & deal model change (PPL to signed case model) | PPL | Signed case model |',
].join('\n'));
assert.strictEqual(oldTerms.fields.packLeads, null, 'signed-case change must not resurrect 75 or 72 leads');
assert.strictEqual(oldTerms.fields.pricePerLead, null);
assert.strictEqual(oldTerms.fields.cap, null);

// PA spend split. 0 J Fine leads and 0 overflow -> KM 100%, J Fine $0.
// Overflow joins the denominator; that share is not J Fine's.
assert.strictEqual(math.paLeadShare(4, 0, 'km'), 1);
assert.strictEqual(math.paLeadShare(4, 0, 'jfine'), 0);
assert.strictEqual(math.paLeadShare(0, 0, 'km'), 1);
assert.strictEqual(math.paLeadShare(0, 0, 'jfine'), 0);
assert.ok(Math.abs(math.paLeadShare(3, 1, 'km') - 0.75) < 1e-12);
assert.ok(Math.abs(math.paLeadShare(3, 1, 'jfine') - 0.25) < 1e-12);
assert.ok(Math.abs(math.paLeadShare(3, 1, 'km') + math.paLeadShare(3, 1, 'jfine') - 1) < 1e-12);
assert.ok(Math.abs(math.paLeadShare(7, 0, 'km', 1) - 7 / 8) < 1e-12);
assert.strictEqual(math.paLeadShare(7, 0, 'jfine', 1), 0);
assert.ok(Math.abs(math.paLeadShare(4, 3, 'jfine', 0) - 3 / 7) < 1e-12);

const paSpend = [
  { date: '2026-12-01', spend: 100 },
  { date: '2026-12-23', spend: 80 },
  { date: '2026-12-24', spend: 60 },
];
const kmLeads = [
  { date: '2026-12-01', leads: 5 },
  { date: '2026-12-23', leads: 2 },
  { date: '2026-12-24', leads: 3 },
];
const jfNone = new Map();
const kmHist = math.paSharedSpend(paSpend, kmLeads, jfNone, 'km');
const jfHist = math.paSharedSpend(paSpend, kmLeads, jfNone, 'jfine');
assert.deepStrictEqual(kmHist.map((r) => r.spend), [100, 80, 60], 'zero J Fine leads leaves KM historical spend unchanged');
assert.deepStrictEqual(jfHist.map((r) => r.spend), [0, 0, 0]);

const jfDay = new Map([['2026-12-24', 1]]);
const kmShare = math.paSharedSpend(paSpend, kmLeads, jfDay, 'km');
const jfShare = math.paSharedSpend(paSpend, kmLeads, jfDay, 'jfine');
assert.strictEqual(kmShare.find((r) => r.date === '2026-12-01').spend, 100);
assert.strictEqual(jfShare.find((r) => r.date === '2026-12-01').spend, 0);
assert.strictEqual(kmShare.find((r) => r.date === '2026-12-23').spend, 80, 'Jade TEST day still has 0 real J Fine leads');
assert.ok(Math.abs(kmShare.find((r) => r.date === '2026-12-24').spend - 45) < 1e-9, '3 KM / 4 total × $60');
assert.ok(Math.abs(jfShare.find((r) => r.date === '2026-12-24').spend - 15) < 1e-9, '1 J Fine / 4 total × $60');
assert.ok(Math.abs(
  kmShare.find((r) => r.date === '2026-12-24').spend + jfShare.find((r) => r.date === '2026-12-24').spend - 60
) < 1e-9);

const overflowDay = math.paSharedSpend(
  [{ date: '2026-12-02', spend: 592.88 }],
  [{ date: '2026-12-02', leads: 7 }],
  new Map(),
  'km',
  new Map([['2026-12-02', 1]])
);
assert.strictEqual(overflowDay[0].spend, 518.77, 'Dec 2 overflow takes Marvin Gunn out of KM spend');
assert.strictEqual(math.paSharedSpend(
  [{ date: '2026-12-28', spend: 711.12 }],
  [{ date: '2026-12-28', leads: 4 }],
  new Map([['2026-12-28', 3]]),
  'jfine'
)[0].spend, 304.77);

const spendLeads = [{
  createdDate: '2026-12-24', status: 'Reviewing',
  origin: { campaignId: math.PA_SHARED_CAMPAIGN_ID, campaignName: math.PA_SHARED_CAMPAIGN_NAME, walkerDate: '2026-12-24' },
}];
const walker = {
  campaigns: [{ campaignId: math.PA_SHARED_CAMPAIGN_ID, name: math.PA_SHARED_CAMPAIGN_NAME }],
  spendDaily: [{ campaignId: math.PA_SHARED_CAMPAIGN_ID, date: '2026-12-24', spend: 60 }],
  leadsDaily: [{ campaignId: math.PA_SHARED_CAMPAIGN_ID, date: '2026-12-24', leads: 4 }],
};
const deducted = jfine.campaignSpend(spendLeads, walker);
assert.ok(Math.abs(deducted.total - 15) < 1e-9);
assert.strictEqual(jfine.campaignSpend([], walker).total, 0, 'no J Fine leads charges $0');

const server = fs.readFileSync('server.js', 'utf8');
assert.ok(server.includes("'/jfine-api/data'"));
assert.ok(server.includes("root = 'jfine-public'"));
assert.ok(server.includes("rel === '/jfine'"));
assert.ok(server.includes('jfine.pollAll()'));
assert.ok(server.includes("jfine.updateGoogleSpend(rows)"));
assert.ok(/jfine/.test(server) && server.includes('wantsClientView'));
assert.ok(fs.readFileSync('jfine-public/app.js', 'utf8').includes('ruyInvoiceGroupSelector') || fs.readFileSync('jfine-public/app.js', 'utf8').includes("optgroup[data-invoices]") || fs.readFileSync('jfine-public/app.js', 'utf8').includes('ruyInvoiceGroupSelector()'));
assert.ok(!fs.readFileSync('jfine-public/app.js', 'utf8').includes('optgroup[[data-invoices]]'));
assert.ok(!fs.readFileSync('client-public/app.js', 'utf8').includes('optgroup[[data-invoices]]'));
assert.ok(fs.readFileSync('jfine.js', 'utf8').includes('sheets.googleapis.com'));
assert.ok(fs.readFileSync('jfine.js', 'utf8').includes('OAUTH_REFRESH_TOKEN'));
assert.ok(!/docs\.google\.com\/spreadsheets\/d\/.*htmlview/.test(fs.readFileSync('jfine.js', 'utf8')));
assert.ok(!fs.readFileSync('jfine.js', 'utf8').includes('export?format=csv'));

console.log('jfine-check ok');
