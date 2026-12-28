// Henningsen pack tracker: private OAuth sheet, Pack 01 leads, own-campaign spend
// from Dec 21, and $412 PPL math. Run: node henningsen-pack-check.js
const assert = require('assert');
const fs = require('fs');
const { parseCSVRows } = require('./csv-utils');
const henningsen = require('./henningsen');
const packConfig = require('./shared/pack-config');

const pack01 = [
  'PACK 01  |  6 of 50 leads  |  12/20 – open  |  Henningsen  |  Personal injury – GA',
  'Pack ID prefix P01- lives in column A.',
  'THIS PACK · NEW,,CONTACTED,QUALIFIED,SIGNED,NOT QUALIFIED,REMAINING TO WORK (NEW)',
  '4,,0,0,0,2,4 of 6 still New',
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P01-001,12/21/2026,Masika Williams,(770) 771-9797,,,Not qualified,,This person did not receive medical treatment. Email: masikabermudez730@gmail.com',
  'P01-002,12/21/2026,Robert Murray,(678) 434-2754,,,Not qualified,,"he hit a police officer. Email: robertmurray72010@gmail.com"',
  'P01-003,12/22/2026,Ashley Peoples,(404) 693-1045,,,New,she hung up,Email: mrspeoples2012@gmail.com',
  'P01-004,12/23/2026,Kimberly Hood-Collom,(864) 824-0601,,,New,,Email: kimberlyhoodcollom3133@gmail.com',
  'P01-005,12/23/2026,Jordan David,(762) 239-8759,,,New,,Email: jordandlunsford@gmail.com',
  'P01-006,12/27/2026,Shacori Lowe,(404) 324-9295,,,New,,Email: chozen5mommyy@gmail.com',
  ',,,,,,,,',
  'P01-007,,,,,,,,',
].join('\n');

assert.strictEqual(henningsen.PACK_DOC_ID, '1Ulfto-Vrc1zqQuQKcdeanqpOOjHryd3J9Fj26h58uCI');
assert.deepStrictEqual(henningsen.KNOWN_PACKS.map((t) => t.gid), ['972045308']);
assert.strictEqual(henningsen.findPackHeader(parseCSVRows(pack01)), 4, 'Pack 01 header is row 5');
assert.ok(!fs.readFileSync('henningsen.js', 'utf8').includes('csvUrl('), 'private tracker is not read by public CSV export');
assert.ok(fs.readFileSync('henningsen.js', 'utf8').includes('OAUTH_REFRESH_TOKEN'));

const parsed = henningsen.parsePackCsv(pack01, { gid: '972045308', name: 'Pack 01 - Dec26' });
assert.strictEqual(parsed.length, 6, 'blank and template rows are ignored');
const leads = henningsen.assignPackInvoices(henningsen.dedupePackLeads(parsed));
assert.strictEqual(leads.length, 6);
assert.strictEqual(leads.filter((l) => l.status === 'Reviewing').length, 4);
assert.strictEqual(leads.filter((l) => l.status === 'Rejected').length, 2);
assert.strictEqual(leads.filter((l) => l.status === 'Signed').length, 0);
assert.strictEqual(leads.find((l) => l.leadId === 'P01-001').createdDate, '2026-12-21');
assert.strictEqual(leads.find((l) => l.leadId === 'P01-001').email, 'masikabermudez730@gmail.com');
assert.strictEqual(leads.find((l) => l.leadId === 'P01-006').createdDate, '2026-12-27');
assert.ok(leads.every((l) => l.invoice === 1));

const figures = packConfig.henningsenFigures(leads, { start: null, end: null });
assert.strictEqual(figures.pricePerLead, 412);
assert.strictEqual(figures.packSize, 50);
assert.strictEqual(figures.delivered, 6);
assert.strictEqual(figures.billed, 6);
assert.strictEqual(figures.revenue, 2472);
assert.strictEqual(figures.remaining, 44);
assert.strictEqual(figures.budgetLeft, 18128);
assert.strictEqual(figures.orderAmount, 20600);

const summary = packConfig.henningsenInvoiceSummary(leads);
assert.strictEqual(summary.length, 1);
assert.strictEqual(summary[0].label, '1st Invoice (Pack 01)');
assert.strictEqual(packConfig.ruyInvoiceGroupSelector(), 'optgroup[data-invoices]');

const spendRows = [
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-21', spend: 642.01 },
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-22', spend: 659.80 },
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-23', spend: 570.24 },
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-24', spend: 219.63 },
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-25', spend: 118.82 },
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-26', spend: 59.23 },
  { platform: 'GOOGLE', campaignId: '111', campaignName: 'GEORGIA - YT - Long Form - 021226', date: '2026-12-21', spend: 900 },
  { platform: 'GOOGLE', campaignId: '222', campaignName: 'PPL - GEORGIA - YT - Long Form - 032426', date: '2026-12-22', spend: 800 },
  { platform: 'GOOGLE', campaignId: '333', campaignName: 'WAGENCY - GA - YT - LF - 07 14 26', date: '2026-12-23', spend: 700 },
  { platform: 'GOOGLE', campaignId: '444', campaignName: 'WAGENCY - GA - YT - LF - 101326', date: '2026-12-24', spend: 600 },
  { platform: 'GOOGLE', campaignId: '24653638002', campaignName: 'GA Performance - YT - LF - 12 21 26', date: '2026-12-20', spend: 50 },
];
const matched = henningsen.spendFromRows(spendRows);
assert.strictEqual(matched.spendDaily.length, 6);
const dec21to26 = matched.spendDaily.reduce((a, r) => a + r.spend, 0);
assert.ok(Math.abs(dec21to26 - 2269.73) < 1e-9, 'Dec 21-26 spend is $2,269.73');
assert.ok(!matched.spendDaily.some((r) => r.date === '2026-12-20'), 'spend before launch is left out');

const spent = henningsen.campaignSpend(leads, matched.spendDaily, { start: null, end: null });
assert.ok(Math.abs(spent.total - 2269.73) < 1e-9);
const profit = figures.revenue - spent.total;
assert.ok(Math.abs(profit - 202.27) < 1e-9, 'profit is revenue minus campaign spend');

const invoiceSpend = henningsen.campaignSpend(leads, matched.spendDaily, { invoice: 1 });
assert.ok(Math.abs(invoiceSpend.total - 2269.73) < 1e-9);

const line = packConfig.henningsenPackLine(leads);
assert.strictEqual(line.purchased, 50);
assert.strictEqual(line.delivered, 6);
assert.strictEqual(line.pricePerLead, 412);

const src = [
  fs.readFileSync('henningsen-public/app.js', 'utf8'),
  fs.readFileSync('client-public/app.js', 'utf8'),
];
for (const text of src) {
  assert.ok(text.includes('ruyInvoiceGroupSelector') || text.includes('optgroup[data-invoices]') || text.includes('henningsenInvoiceSummary'));
  assert.ok(!text.includes('optgroup[[data-invoices]]'));
}
assert.ok(fs.readFileSync('henningsen-public/app.js', 'utf8').includes('ruyInvoiceGroupSelector'));
assert.ok(fs.readFileSync('server.js', 'utf8').includes("root = 'henningsen-public'") || fs.readFileSync('server.js', 'utf8').includes("root = 'henningsen-public'") || fs.readFileSync('server.js', 'utf8').includes("henningsen-public"));
assert.ok(fs.readFileSync('server.js', 'utf8').includes('/henningsen-api/data'));
assert.ok(fs.readFileSync('shared/sidebar.js', 'utf8').includes('/henningsen/'));
assert.ok(fs.readFileSync('overview-clients.js', 'utf8').includes('henningsenRow'));
assert.ok(fs.readFileSync('client-details.js', 'utf8').includes("henningsen: { terms: '1gaakyhkd03' }"));

console.log('henningsen-pack-check ok');
