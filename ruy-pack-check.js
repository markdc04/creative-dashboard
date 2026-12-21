// Ruy's invoices follow the Lead Pack Tracker. Pack 01 is the 1st Invoice.
// Pack 02 is the 2nd Invoice (7 signed cases, no lead cap). The 3rd Invoice
// opens after those 7 signed cases, or when a Pack 03 tab is added. A shared
// day is split by membership, and P02-045 stays on the 2nd Invoice even though
// the date is 12/06. Run: node ruy-pack-check.js
const assert = require('assert');
const fs = require('fs');
const packConfig = require('./shared/pack-config');
const math = require('./shared/client-math');
const ruy = require('./ruy');
const clientView = require('./client-view');

function member(pack, n, date, opts) {
  const o = opts || {};
  const id = 'P' + String(pack).padStart(2, '0') + '-' + String(n).padStart(3, '0');
  return {
    leadId: id,
    createdDate: date,
    name: o.name || ('Lead ' + id),
    email: o.email || (id.toLowerCase() + '@example.com'),
    phone: o.phone || String(4000000000 + pack * 1000 + n),
    signed: !!o.signed,
    status: o.signed ? 'Signed' : 'New',
    note: o.note || ('Email: ' + (o.email || (id.toLowerCase() + '@example.com'))),
  };
}

const billieEmail = 'bjwright6400@gmail.com';
const pack1 = [];
for (let n = 1; n <= 50; n++) {
  let date = '2026-11-' + String(((n - 1) % 15) + 16).padStart(2, '0');
  if (n >= 42 && n <= 45) date = '2026-12-' + String(n - 34).padStart(2, '0'); // 12/08–12/11 would be wrong under a Dec 8 cutoff; 42–45 are 12/08–12/11
  if (n >= 46) date = '2026-12-11';
  if (n === 20) date = '2026-11-25';
  if (n === 39) date = '2026-12-06';
  pack1.push(member(1, n, date, {
    signed: n === 20,
    name: n === 39 ? 'Billie Wright Jr' : undefined,
    email: n === 39 ? billieEmail : undefined,
    note: n === 39 ? 'Email: ' + billieEmail + ' | Moved to Pack 02 as P02-045' : undefined,
  }));
}
// 42 → 12/08, 43 → 12/09, 44 → 12/10, 45 → 12/11, then 46–50 also 12/11. That's 6 pack-1
// leads on 12/11 (45 and 46–50). The live tracker has 5. Pin 45 back to 12/10.
pack1.find((l) => l.leadId === 'P01-045').createdDate = '2026-12-10';

const pack2 = [];
const pack2Signed = new Set([1, 20, 33, 41, 45]);
for (let n = 1; n <= 47; n++) {
  let date = '2026-12-14';
  if (n <= 2) date = '2026-12-11';
  if (n === 45) date = '2026-12-06';
  if (n >= 46) date = '2026-12-21';
  pack2.push(member(2, n, date, {
    signed: pack2Signed.has(n),
    name: n === 45 ? 'Billie Wright Jr' : undefined,
    email: n === 45 ? billieEmail : undefined,
    note: n === 45 ? 'Email: ' + billieEmail + ' | moved from Pack 01 (P01-039)' : undefined,
  }));
}

function crmFrom(row, status) {
  return {
    createdDate: row.createdDate,
    name: row.name,
    email: row.email,
    phone: row.phone,
    status: status || 'Reviewing',
    note: '',
  };
}
const kept1 = pack1.filter((l) => !packConfig.ruyMovedAway(l.note));
const crm = kept1.map((l) => crmFrom(l, l.leadId === 'P01-020' ? 'Signed' : 'Reviewing'))
  .concat(pack2.map((l) => crmFrom(l, (l.leadId === 'P02-001' || l.leadId === 'P02-045') ? 'Signed' : 'Reviewing')))
  .concat([crmFrom(member(9, 1, '2026-11-11', { name: 'Johan Conrad', email: 'margarete09@example.net' }), 'Reviewing')]);
// P02-033 is signed on the tracker and still "Reviewing" on the CRM. The tag upgrades it.
assert.strictEqual(crm.find((l) => l.email === 'p02-033@example.com').status, 'Reviewing');

const invoices = packConfig.ruyInvoicesFromPacks([
  { n: 1, title: 'Pack 01 - Nov16', leads: pack1 },
  { n: 2, title: 'Pack 02 - Dec11', leads: pack2 },
]);
assert.deepStrictEqual(invoices.map((inv) => inv.number), [1, 2]);
const tagged = packConfig.ruyApplyInvoices(crm, packConfig.ruyMembersFromInvoices(invoices));
const invLeads = (n) => tagged.filter((l) => l.invoice === n);
const signed = (rows) => rows.filter((l) => l.status === 'Signed');

assert.strictEqual(invLeads(1).length, 49, '1st Invoice is Pack 01 after P01-039 moved');
assert.strictEqual(signed(invLeads(1)).length, 1);
assert.strictEqual(invLeads(2).length, 47);
assert.strictEqual(signed(invLeads(2)).length, 5, 'tracker Signed upgrades the CRM row');
assert.strictEqual(signed(invLeads(2)).filter((l) => l.email === billieEmail).length, 1);
assert.strictEqual(tagged.filter((l) => l.email === billieEmail).length, 1);
assert.strictEqual(tagged.find((l) => l.email === billieEmail).invoice, 2);
assert.strictEqual(tagged.find((l) => l.email === billieEmail).createdDate, '2026-12-06');
assert.strictEqual(invLeads(1).filter((l) => l.createdDate >= '2026-12-08').length, 9, 'Dec 8–11 Pack 01 leads stay on the 1st Invoice');
assert.strictEqual(invLeads(1).filter((l) => l.createdDate === '2026-12-11').length, 5);
assert.strictEqual(invLeads(2).filter((l) => l.createdDate === '2026-12-11').length, 2);
assert.strictEqual(tagged.filter((l) => !l.invoice).length, 1, 'a CRM lead with no tracker row is not forced onto an invoice');

// Shared campaign day: 5 Pack 01 leads and 2 Pack 02 leads on Dec 11, plus P02-045 on Dec 6.
function origin(date) { return { campaignId: 'C', walkerDate: date }; }
for (const l of invLeads(1).filter((l) => l.createdDate === '2026-12-11')) l.origin = origin('2026-12-11');
for (const l of invLeads(2).filter((l) => l.createdDate === '2026-12-11')) l.origin = origin('2026-12-11');
tagged.find((l) => l.email === billieEmail).origin = origin('2026-12-06');
const walker = {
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
const spendOf = (rows) => math.sharedCampaignSpend(rows, walker).total;
assert.strictEqual(spendOf(invLeads(1)), 55, '5 × (110 / 10) on Dec 11');
assert.strictEqual(spendOf(invLeads(2)), 32, '2 × (110 / 10) on Dec 11 plus 70 / 7 on Dec 6');
assert.strictEqual(spendOf(tagged), 87);
const dec6 = math.sharedCampaignSpend(invLeads(2), walker).days.find((d) => d.date === '2026-12-06');
assert.ok(dec6 && dec6.n === 1 && dec6.deduct === 10, 'P02-045 is charged on Dec 6');
const dec11 = math.sharedCampaignSpend(invLeads(2), walker).days.find((d) => d.date === '2026-12-11');
assert.strictEqual(dec11.n, 2);

const first = packConfig.ruyFigures(tagged, { invoice: 1 });
assert.strictEqual(first.kind, 'pack');
assert.strictEqual(first.cycleLeads, 49);
assert.strictEqual(first.cycleSigned, 1);
assert.strictEqual(first.signedGoal, null);
assert.strictEqual(first.pricePerLead, 500);
assert.strictEqual(first.revenue, 49 * 500);
assert.strictEqual(first.budgetLeft, 0);

const second = packConfig.ruyFigures(tagged, { key: 'inv2' });
assert.strictEqual(second.kind, 'signed-cases');
assert.strictEqual(second.cycleLeads, 47);
assert.strictEqual(second.cycleSigned, 5);
assert.strictEqual(second.signedGoal, 7);
assert.strictEqual(second.remainingCases, 2);
assert.strictEqual(second.pricePerLead, null);
assert.strictEqual(second.revenue, 25000);
assert.ok(Math.abs(second.budgetLeft - 25000 * 2 / 7) < 1e-9);
assert.ok(!/per lead|\$500/.test(second.revenueNote));

const all = packConfig.ruyFigures(tagged, { start: null, end: null });
assert.strictEqual(all.cycleLeads, 47);
assert.strictEqual(all.cycleSigned, 5);
assert.strictEqual(all.signedGoal, 7);
assert.strictEqual(all.pricePerLead, null);
assert.strictEqual(all.revenue, 49 * 500 + 25000);
assert.strictEqual(all.invoiceLabel, '2nd Invoice');
const line = packConfig.ruyPackLine(tagged);
assert.strictEqual(line.signed, 5);
assert.strictEqual(line.signedGoal, 7);
assert.strictEqual(line.leadCount, 47);
assert.strictEqual(line.pricePerLead, null);
assert.strictEqual(line.renewal, false);
assert.ok(line.history.includes('no lead cap'));

const summary = packConfig.ruyInvoiceSummary(tagged);
assert.deepStrictEqual(summary.map((s) => s.label), ['1st Invoice', '2nd Invoice']);
assert.strictEqual(summary[1].open, true);
assert.strictEqual(packConfig.ruyInvoiceGroupSelector(), 'optgroup[data-invoices]');
assert.ok(!packConfig.ruyInvoiceGroupSelector().includes('[['));

// A date window is not an invoice. December still knows Billie is Pack 02, and the
// Dec 11 Pack 01 leads are not pulled into the signed-case goal.
const december = packConfig.ruyFigures(tagged, { start: '2026-12-01', end: '2026-12-31' });
assert.strictEqual(december.cycleSigned, 5);
assert.strictEqual(december.cycleLeads, 47);
assert.ok(december.priorBilled >= 5);

function rollover(extraPacks) {
  const packs = [
    { n: 1, title: 'Pack 01 - Nov16', leads: [member(1, 1, '2026-11-16')] },
    { n: 2, title: 'Pack 02 - Dec11', leads: extraPacks.pack2 },
  ];
  if (extraPacks.pack3) packs.push({ n: 3, title: 'Pack 03 - Jan27', leads: extraPacks.pack3 });
  return packConfig.ruyInvoicesFromPacks(packs);
}
// P02-045's date is earlier than its id. Received order, not id order, decides the cut.
const ordered = [];
ordered.push(member(2, 45, '2026-12-06', { signed: true, email: billieEmail, name: 'Billie Wright Jr' }));
for (let n = 1; n <= 6; n++) ordered.push(member(2, n, '2026-12-' + String(11 + n).padStart(2, '0'), { signed: true }));
ordered.push(member(2, 8, '2026-12-20', { signed: false }));
const overflow = rollover({ pack2: ordered });
assert.deepStrictEqual(overflow.map((inv) => inv.number), [1, 2, 3]);
assert.strictEqual(overflow[1].leads.length, 7);
assert.strictEqual(overflow[1].leads.filter((l) => l.signed).length, 7);
assert.strictEqual(overflow[1].leads[0].leadId, 'P02-045', 'Billie stays on the 2nd Invoice ahead of later ids');
assert.strictEqual(overflow[2].leads.length, 1);
assert.strictEqual(overflow[2].leads[0].leadId, 'P02-008');
assert.strictEqual(overflow[2].open, true);

const viaTab = rollover({
  pack2: pack2,
  pack3: [member(3, 1, '2027-01-04'), member(3, 2, '2027-01-05', { signed: true })],
});
assert.deepStrictEqual(viaTab.map((inv) => inv.number), [1, 2, 3]);
assert.strictEqual(viaTab[1].leads.length, 47);
assert.strictEqual(viaTab[1].leads.filter((l) => l.signed).length, 5);
assert.strictEqual(viaTab[2].pack, 3);
assert.strictEqual(viaTab[2].leads.length, 2);
assert.strictEqual(viaTab[2].signedGoal, 7);
assert.strictEqual(packConfig.ruyInvoiceLabel(3), '3rd Invoice');

// 4th invoice: two full 7-signed segments, then one more lead.
const fourth = [];
for (let n = 1; n <= 15; n++) fourth.push(member(2, n, '2026-12-' + String(10 + (n % 18)).padStart(2, '0'), { signed: n <= 14 }));
// Give them strictly increasing dates so the 7th and 14th signed cases are leads 7 and 14.
fourth.forEach((l, i) => { l.createdDate = '2026-12-' + String(10 + (i < 20 ? i : 0)).padStart(2, '0'); });
const fourthInvoices = rollover({ pack2: fourth });
assert.deepStrictEqual(fourthInvoices.map((inv) => inv.number), [1, 2, 3, 4]);
assert.strictEqual(fourthInvoices[1].leads.length, 7);
assert.strictEqual(fourthInvoices[2].leads.length, 7);
assert.strictEqual(fourthInvoices[3].leads.length, 1);
assert.strictEqual(fourthInvoices[3].leads[0].signed, false);
assert.strictEqual(packConfig.ruyInvoiceLabel(4), '4th Invoice');
const fourthTagged = packConfig.ruyApplyInvoices(
  fourth.map((l) => crmFrom(l, l.signed ? 'Signed' : 'Reviewing')).concat([crmFrom(member(1, 1, '2026-11-16'))]),
  packConfig.ruyMembersFromInvoices(fourthInvoices),
);
const thirdFigures = packConfig.ruyFigures(fourthTagged, { invoice: 3 });
assert.strictEqual(thirdFigures.signedGoal, 7);
assert.strictEqual(thirdFigures.pricePerLead, null);
assert.strictEqual(thirdFigures.revenue, null);
assert.strictEqual(thirdFigures.orderAmount, null);
assert.ok(thirdFigures.revenueNote.includes('no lead cap'));

const both = rollover({
  pack2: ordered,
  pack3: [member(3, 1, '2027-01-04')],
});
assert.deepStrictEqual(both.map((inv) => [inv.number, inv.pack]), [[1, 1], [2, 2], [3, 2], [4, 3]]);

const csv = [
  'PACK 01 banner,,,,,,,,',
  'Pack ID prefix P01-,,,,,,,,',
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P01-020,11/25/2026,Jean Ntakirutimana,(206) 507-4461,,,Signed,,Email: iyavianney@gmail.com',
  'P01-039,12/06/2026,Billie Wright Jr,(346) 496-2750,,,New,,Email: bjwright6400@gmail.com | Moved to Pack 02 as P02-045',
  'P01-046,12/11/2026,Russell Harshaw,(719) 717-6868,,,New,,Email: rustyharshaw@gmail.com',
].join('\n');
const parsed = ruy.parsePackSheet('Pack 01 - Nov16', csv);
assert.strictEqual(parsed.n, 1);
assert.deepStrictEqual(parsed.leads.map((l) => l.leadId), ['P01-020', 'P01-046']);
assert.strictEqual(parsed.leads[0].signed, true);
assert.strictEqual(parsed.leads[0].email, 'iyavianney@gmail.com');
assert.strictEqual(ruy.emailFromNote('Email: rustyharshaw@gmail.com'), 'rustyharshaw@gmail.com');
const tabs = ruy.packTabsFromTitles([['1', 'Summary'], ['2', 'Pack 02 - Dec11'], ['3', 'Pack 01 - Nov16'], ['4', 'Pack 03 - Jan27']]);
assert.deepStrictEqual(tabs.map((t) => t.title), ['Pack 01 - Nov16', 'Pack 02 - Dec11', 'Pack 03 - Jan27']);

const client = clientView.simplifyLeads(tagged, null, { program: false });
assert.strictEqual(client.leads.filter((l) => l.invoice === 1).length, 49);
assert.strictEqual(client.leads.filter((l) => l.invoice === 2 && l.status === 'Signed').length, 5);
assert.ok(client.leads.every((l) => !l.email && !l.phone));

const adminSrc = fs.readFileSync('ruy-public/app.js', 'utf8');
const clientSrc = fs.readFileSync('client-public/app.js', 'utf8');
for (const src of [adminSrc, clientSrc]) {
  assert.ok(src.includes('ruyInvoiceGroupSelector'), src.slice(0, 40));
  assert.ok(!src.includes('optgroup[[data-invoices]]'));
  assert.ok(!src.includes("optgroup[' + attr + ']'".replace('attr', '[data-invoices]')));
}
assert.ok(clientSrc.includes("scope === 'ruy'") || clientSrc.includes('scope !== \'ruy\''));
assert.ok(!fs.readFileSync('bryan-public/app.js', 'utf8').includes('ruyInvoiceGroupSelector'));
assert.ok(!fs.readFileSync('km-public/app.js', 'utf8').includes('ruyInvoiceGroupSelector'));
const serverSrc = fs.readFileSync('server.js', 'utf8');
assert.ok(serverSrc.includes("root === 'ruy-public'"), 'admin and client /ruy/ must not share a cached app.js');

console.log('ruy-pack-check ok');
