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

console.log('ruy-pack-check ok');
