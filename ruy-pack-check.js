// Ruy's pack tracker: header on row 5, Pack 01 + Pack 02, a moved lead counted once,
// and ad spend charged on Date received. Run: node ruy-pack-check.js
const assert = require('assert');
const { parseCSVRows } = require('./csv-utils');
const ruy = require('./ruy');
const packConfig = require('./shared/pack-config');
const { _build } = require('./client-sheet-sync');

const pack01 = [
  'PACK 01  |  50 of 50 leads  |  11/16 – 12/11  |  Ruy Mireles',
  'Pack ID prefix P01- lives in column A.',
  'THIS PACK · NEW,,CONTACTED,QUALIFIED,SIGNED,NOT QUALIFIED',
  '30,,7,0,1,12',
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P01-020,11/25/2026,Jean Ntakirutimana,(210) 555-0101,TX,MVA,Signed,,Email: iyavianney@gmail.com',
  'P01-038,12/06/2026,Other Person,(346) 111-2222,TX,MVA,New,,Email: other.person@gmail.com',
  'P01-039,12/06/2026,Billie Wright Jr,(346) 496-2750,TX,MVA,New,,Email: bjwright6400@gmail.com | Moved to Pack 02 as P02-045',
  'P01-050,12/11/2026,Not A Case,(210) 555-0199,TX,MVA,Not qualified,,"Email: someone@gmail.com | signed with another lawyer, already settled"',
  'P01-099,12/08/2026,Kept Source,(210) 555-0188,TX,MVA,Contacted,,Email: kept.source@gmail.com | Moved to Pack 02 as P02-999',
].join('\n');

const pack02 = [
  'PACK 02  |  47 of 50 leads  |  12/10 – open  |  Ruy Mireles',
  'Pack ID prefix P02- lives in column A.',
  'THIS PACK · NEW,,CONTACTED,QUALIFIED,SIGNED',
  '2,,11,3,5',
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P02-001,12/11/2026,Cindy Wood,(817) 437-8777,TX,MVA-1,Signed,12/17/2026,"Email: whowasit@att.net | Signed 12/15, retainer completed | dropped?"',
  'P02-045,12/06/2026,Billie Wright Jr,(346) 496-2750,TX,MVA,Signed,12/13/2026,"Email: bjwright6400@gmail.com | Signed 12/13 (stepdaughter signed), transferred to Ruy | moved from Pack 01 (P01-039)"',
].join('\n');

assert.strictEqual(ruy.findPackHeader(parseCSVRows(pack01)), 4, 'Pack 01 header is row 5');
assert.strictEqual(ruy.findPackHeader(parseCSVRows(pack02)), 4, 'Pack 02 header is row 5');
assert.deepStrictEqual(ruy.KNOWN_PACKS.map((t) => t.gid).sort(), ['63762675', '972045308']);
assert.strictEqual(ruy.PACK_DOC_ID, '1v7FaR0Ej-1kS_uuEKKT7UMgKE5mwJDcIuu8Ya9cFy9I');

const parsed = ruy.parsePackCsv(pack01, { gid: '972045308', name: 'Pack 01 - Nov16' })
  .concat(ruy.parsePackCsv(pack02, { gid: '63762675', name: 'Pack 02 - Dec11' }));
assert.strictEqual(parsed.length, 7, 'both packs, including the source row that will be dropped');
const leads = ruy.dedupePackLeads(parsed);
const ids = leads.map((l) => l.leadId).sort();
assert.deepStrictEqual(ids, ['P01-020', 'P01-038', 'P01-050', 'P01-099', 'P02-001', 'P02-045']);

const onDec6 = leads.filter((l) => l.createdDate === '2026-12-06');
assert.strictEqual(onDec6.length, 2, 'Billie is not a second row on 12/06');
const billie = onDec6.filter((l) => /billie/i.test(l.name));
assert.strictEqual(billie.length, 1);
assert.strictEqual(billie[0].leadId, 'P02-045');
assert.strictEqual(billie[0].status, 'Signed');
assert.strictEqual(billie[0].email, 'bjwright6400@gmail.com');
assert.strictEqual(billie[0].pack, 'Pack 02 - Dec11');
assert.ok(!leads.some((l) => l.leadId === 'P01-039'));

const jean = leads.find((l) => l.leadId === 'P01-020');
assert.strictEqual(jean.status, 'Signed');
assert.strictEqual(jean.createdDate, '2026-11-25');
assert.strictEqual(jean.email, 'iyavianney@gmail.com');

const notACase = leads.find((l) => l.leadId === 'P01-050');
assert.strictEqual(notACase.status, 'Rejected', 'Not qualified stays rejected when the note says signed');
assert.strictEqual(notACase.statusText, 'Not qualified');

const cindy = leads.find((l) => l.leadId === 'P02-001');
assert.strictEqual(cindy.status, 'Signed', 'Status Signed wins over a dropped? note');
assert.strictEqual(cindy.caseType, 'MVA-1');

const kept = leads.find((l) => l.leadId === 'P01-099');
assert.strictEqual(kept.status, 'Reviewing', 'Contacted is still in review');
assert.ok(kept, 'a move whose destination row is missing is kept');

const figures = packConfig.ruyFigures(leads, { start: null, end: null });
assert.strictEqual(figures.signedGoal, 7);
assert.strictEqual(figures.pricePerLead, null);
assert.strictEqual(figures.cycleStart, '2026-12-08');
assert.strictEqual(figures.cycleSigned, 1, 'only Cindy was received on or after Dec 8 and Signed');
assert.ok(figures.priorLeads >= 1);

// Date received is the spend day. A lead whose form was logged the day before is still
// charged on the day it was received. A day with spend and no received lead is not charged.
const spendLeads = [
  { name: 'Early form', createdDate: '2026-12-14', status: 'Reviewing', origin: { campaignId: 'C', campaignName: 'TX', walkerDate: '2026-12-13', adName: 'Ad A' } },
  { name: 'Same day', createdDate: '2026-12-14', status: 'Signed', origin: { campaignId: 'C', campaignName: 'TX', walkerDate: '2026-12-14', adName: 'Ad A' } },
  { name: 'Later', createdDate: '2026-12-16', status: 'Reviewing', origin: { campaignId: 'C', campaignName: 'TX', walkerDate: '2026-12-16', adName: 'Ad B' } },
];
const walker = {
  campaigns: [{ campaignId: 'C', name: 'TX' }],
  spendDaily: [
    { campaignId: 'C', date: '2026-12-13', spend: 100 },
    { campaignId: 'C', date: '2026-12-14', spend: 50 },
    { campaignId: 'C', date: '2026-12-15', spend: 80 },
    { campaignId: 'C', date: '2026-12-16', spend: 30 },
  ],
  leadsDaily: [
    { campaignId: 'C', date: '2026-12-13', leads: 10 },
    { campaignId: 'C', date: '2026-12-14', leads: 5 },
    { campaignId: 'C', date: '2026-12-15', leads: 8 },
    { campaignId: 'C', date: '2026-12-16', leads: 3 },
  ],
};
const spent = ruy.campaignSpend(spendLeads, walker);
const byDate = new Map(spent.days.map((d) => [d.date, d]));
assert.deepStrictEqual([...byDate.keys()].sort(), ['2026-12-14', '2026-12-16']);
assert.strictEqual(byDate.get('2026-12-14').n, 2);
assert.ok(Math.abs(byDate.get('2026-12-14').deduct - 20) < 1e-9, '2 × ($50 / 5) on the received day');
assert.ok(Math.abs(byDate.get('2026-12-16').deduct - 10) < 1e-9, '1 × ($30 / 3)');
assert.ok(Math.abs(spent.total - 30) < 1e-9);
assert.ok(!byDate.has('2026-12-13'), 'the form day is not charged when the lead was received later');
assert.ok(!byDate.has('2026-12-15'), 'a spend day with no received lead is not charged');

const sheets = _build.ruySheets({ leads: spendLeads, walker });
const dailyDates = sheets.daily.rows.map((row) => row[0]);
assert.deepStrictEqual(dailyDates, ['2026-12-16', '2026-12-14']);
assert.ok(Math.abs(sheets.daily.rows.find((row) => row[0] === '2026-12-14')[6] - 20) < 1e-9);
assert.strictEqual(sheets.leads.header[0], 'Date received');
assert.strictEqual(sheets.leads.header[1], 'Lead ID');
assert.strictEqual(sheets.leads.statusCol, 8);

// Invoices follow the packs. Untagged leads above still use the Dec 8 cutoff.
// Once a lead carries its pack, Pack 01 is the 1st Invoice and Pack 02 is the
// 2nd, including Billie on 12/06. A shared day is split by membership.
const tagged = ruy.assignPackInvoices(leads);
assert.strictEqual(tagged.find((l) => l.leadId === 'P01-020').invoice, 1);
assert.strictEqual(tagged.find((l) => l.leadId === 'P01-038').invoice, 1);
assert.strictEqual(tagged.find((l) => l.leadId === 'P02-045').invoice, 2);
assert.strictEqual(tagged.find((l) => l.leadId === 'P02-001').invoice, 2);
const taggedFigures = packConfig.ruyFigures(tagged, { invoice: 2 });
assert.strictEqual(taggedFigures.cycleSigned, 2, 'Cindy and Billie are both on the 2nd Invoice');
assert.strictEqual(taggedFigures.signedGoal, 7);
assert.strictEqual(taggedFigures.pricePerLead, null);
assert.strictEqual(packConfig.ruyFigures(tagged, { invoice: 1 }).pricePerLead, 500);
assert.strictEqual(packConfig.ruyInvoiceGroupSelector(), 'optgroup[data-invoices]');

function member(pack, n, date, opts) {
  const o = opts || {};
  const id = 'P' + String(pack).padStart(2, '0') + '-' + String(n).padStart(3, '0');
  return {
    leadId: id, pack: 'Pack 0' + pack, createdDate: date,
    name: o.name || ('Lead ' + id),
    email: o.email || (id.toLowerCase() + '@example.com'),
    phone: String(4000000000 + pack * 1000 + n),
    status: o.signed ? 'Signed' : 'Reviewing',
    note: '',
  };
}
const pack1 = [];
for (let n = 1; n <= 50; n++) {
  let date = '2026-11-20';
  if (n === 39) date = '2026-12-06';
  if (n >= 46) date = '2026-12-11';
  pack1.push(member(1, n, date, {
    signed: n === 20,
    name: n === 39 ? 'Billie Wright Jr' : undefined,
    note: n === 39 ? 'Moved to Pack 02 as P02-045' : '',
  }));
}
pack1.find((l) => l.leadId === 'P01-039').note = 'Email: bjwright6400@gmail.com | Moved to Pack 02 as P02-045';
const pack2 = [];
const pack2Signed = new Set([1, 20, 33, 41, 45]);
for (let n = 1; n <= 47; n++) {
  let date = '2026-12-14';
  if (n <= 2) date = '2026-12-11';
  if (n === 45) date = '2026-12-06';
  pack2.push(member(2, n, date, { signed: pack2Signed.has(n), name: n === 45 ? 'Billie Wright Jr' : undefined }));
}
const invoiceLeads = ruy.assignPackInvoices(ruy.dedupePackLeads(pack1.concat(pack2)));
const inv = (n) => invoiceLeads.filter((l) => l.invoice === n);
assert.strictEqual(inv(1).length, 49);
assert.strictEqual(inv(1).filter((l) => l.status === 'Signed').length, 1);
assert.strictEqual(inv(2).length, 47);
assert.strictEqual(inv(2).filter((l) => l.status === 'Signed').length, 5);
assert.strictEqual(inv(2).find((l) => l.leadId === 'P02-045').createdDate, '2026-12-06');
assert.strictEqual(inv(1).filter((l) => l.createdDate === '2026-12-11').length, 5);
assert.strictEqual(inv(2).filter((l) => l.createdDate === '2026-12-11').length, 2);
for (const l of inv(1).filter((l) => l.createdDate === '2026-12-11')) l.origin = { campaignId: 'C', walkerDate: '2026-12-10' };
for (const l of inv(2).filter((l) => l.createdDate === '2026-12-11')) l.origin = { campaignId: 'C', walkerDate: '2026-12-10' };
invoiceLeads.find((l) => l.leadId === 'P02-045').origin = { campaignId: 'C', walkerDate: '2026-12-05' };
const splitWalker = {
  campaigns: [{ campaignId: 'C', name: 'Texas' }],
  spendDaily: [
    { campaignId: 'C', date: '2026-12-11', spend: 110 },
    { campaignId: 'C', date: '2026-12-06', spend: 70 },
  ],
  leadsDaily: [
    { campaignId: 'C', date: '2026-12-11', leads: 10 },
    { campaignId: 'C', date: '2026-12-06', leads: 7 },
  ],
};
assert.strictEqual(ruy.campaignSpend(inv(1), splitWalker).total, 55);
assert.strictEqual(ruy.campaignSpend(inv(2), splitWalker).total, 32);
const secondDays = ruy.campaignSpend(inv(2), splitWalker).days;
assert.strictEqual(secondDays.find((d) => d.date === '2026-12-06').n, 1);
assert.strictEqual(secondDays.find((d) => d.date === '2026-12-11').n, 2);

function rollover(extra) {
  const rows = [member(1, 1, '2026-11-16')].concat(extra.pack2 || []);
  if (extra.pack3) rows.push(...extra.pack3);
  return packConfig.ruyInvoiceSummary(ruy.assignPackInvoices(rows));
}
const ordered = [member(2, 45, '2026-12-06', { signed: true, name: 'Billie Wright Jr' })];
for (let n = 1; n <= 6; n++) ordered.push(member(2, n, '2026-12-' + String(11 + n).padStart(2, '0'), { signed: true }));
ordered.push(member(2, 8, '2026-12-20'));
const overflow = rollover({ pack2: ordered });
assert.deepStrictEqual(overflow.map((s) => s.number), [1, 2, 3]);
assert.strictEqual(overflow[1].signed, 7);
assert.strictEqual(overflow[1].leads, 7);
assert.strictEqual(overflow[2].leads, 1);
assert.strictEqual(overflow[2].label, '3rd Invoice');

const viaTab = rollover({
  pack2: pack2,
  pack3: [member(3, 1, '2027-01-04'), member(3, 2, '2027-01-05', { signed: true })],
});
assert.deepStrictEqual(viaTab.map((s) => s.label), ['1st Invoice', '2nd Invoice']);
assert.strictEqual(viaTab[1].leads, 49, 'Pack 03 stays on the 2nd Invoice while Pack 02 has fewer than 7 signed cases');
assert.strictEqual(viaTab[1].signed, 6);
assert.ok(!viaTab.some((s) => s.number === 3), 'a Pack 03 tab does not open a 3rd Invoice by itself');

// Live shape: Pack 02 filled to 50 leads with 6 signed cases, then Pack 03
// received 8 more leads and 0 signed cases. Those 58 leads stay on the 2nd Invoice.
const livePack2 = [];
const livePack2Signed = new Set([1, 20, 33, 41, 45, 50]);
for (let n = 1; n <= 50; n++) {
  let date = '2026-12-14';
  if (n <= 2) date = '2026-12-11';
  if (n === 45) date = '2026-12-06';
  if (n >= 46) date = '2026-12-21';
  livePack2.push(member(2, n, date, { signed: livePack2Signed.has(n) }));
}
const livePack3 = [];
for (let n = 1; n <= 8; n++) {
  livePack3.push(member(3, n, n === 1 ? '2026-12-22' : (n <= 5 ? '2026-12-23' : (n <= 7 ? '2026-12-24' : '2026-12-25'))));
}
const liveRows = [member(1, 1, '2026-11-16', { signed: true })].concat(livePack2, livePack3);
const liveTagged = ruy.assignPackInvoices(liveRows);
const liveSummary = packConfig.ruyInvoiceSummary(liveTagged);
assert.deepStrictEqual(liveSummary.map((s) => s.label), ['1st Invoice', '2nd Invoice']);
assert.strictEqual(liveSummary[1].leads, 58);
assert.strictEqual(liveSummary[1].signed, 6);
assert.strictEqual(liveSummary[1].open, true);
assert.ok(liveTagged.filter((l) => /^P03-/.test(l.leadId)).every((l) => l.invoice === 2));
const liveFigures = packConfig.ruyFigures(liveTagged, { start: null, end: null });
assert.strictEqual(liveFigures.invoice, 2);
assert.strictEqual(liveFigures.invoiceLabel, '2nd Invoice');
assert.strictEqual(liveFigures.cycleLeads, 58);
assert.strictEqual(liveFigures.cycleSigned, 6);
assert.strictEqual(liveFigures.remainingCases, 1);
assert.strictEqual(packConfig.ruyFigures(liveTagged, { invoice: 2 }).cycleLeads, 58);
assert.strictEqual(packConfig.ruyPackLine(liveTagged).signed, 6);
assert.strictEqual(packConfig.ruyPackLine(liveTagged).remaining, 1);

// The 7th signed case can land on Pack 03. That lead stays on the 2nd Invoice;
// only later leads open the 3rd Invoice.
const seventhOnPack3 = rollover({
  pack2: livePack2,
  pack3: livePack3.concat([
    member(3, 9, '2026-12-26', { signed: true }),
    member(3, 10, '2026-12-27'),
  ]),
});
assert.deepStrictEqual(seventhOnPack3.map((s) => s.number), [1, 2, 3]);
assert.strictEqual(seventhOnPack3[1].signed, 7);
assert.strictEqual(seventhOnPack3[1].leads, 59);
assert.strictEqual(seventhOnPack3[2].leads, 1);
assert.strictEqual(seventhOnPack3[2].label, '3rd Invoice');

// The 7th signed case can also land on Pack 02. Pack 03 then belongs to the 3rd Invoice.
const pack2Complete = livePack2.concat([member(2, 51, '2026-12-21', { signed: true })]);
const seventhOnPack2 = rollover({
  pack2: pack2Complete,
  pack3: livePack3,
});
assert.deepStrictEqual(seventhOnPack2.map((s) => s.number), [1, 2, 3]);
assert.strictEqual(seventhOnPack2[1].signed, 7);
assert.strictEqual(seventhOnPack2[1].leads, 51);
assert.strictEqual(seventhOnPack2[2].leads, 8);
assert.strictEqual(seventhOnPack2[2].signed, 0);

const fourth = [];
for (let n = 1; n <= 15; n++) {
  fourth.push(member(2, n, '2026-12-' + String(10 + n).padStart(2, '0'), { signed: n <= 14 }));
}
const fourthSummary = rollover({ pack2: fourth });
assert.deepStrictEqual(fourthSummary.map((s) => s.number), [1, 2, 3, 4]);
assert.strictEqual(fourthSummary[3].label, '4th Invoice');
assert.strictEqual(fourthSummary[3].leads, 1);

const fs = require('fs');
for (const src of [fs.readFileSync('ruy-public/app.js', 'utf8'), fs.readFileSync('client-public/app.js', 'utf8')]) {
  assert.ok(src.includes('ruyInvoiceGroupSelector'));
  assert.ok(!src.includes('optgroup[[data-invoices]]'));
}
assert.ok(fs.readFileSync('server.js', 'utf8').includes("root === 'ruy-public'"));
assert.ok(!fs.readFileSync('bryan-public/app.js', 'utf8').includes('ruyInvoiceGroupSelector'));

console.log('ruy-pack-check ok');
