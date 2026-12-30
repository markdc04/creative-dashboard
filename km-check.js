// KM Law: n8n signed cases from Dec 1, name+date dedupe, pre-Dec history,
// and the PA CPL spend split with J Fine and overflow.
// Run: node km-check.js
const assert = require('assert');
const fs = require('fs');
const km = require('./km');
const math = require('./shared/client-math');
const overflow = require('./pa-overflow');
const jfine = require('./jfine');

assert.strictEqual(km.N8N_DOC_ID, '1hFoTqbXqnwcpk3vWnSqgkswe-ayAQXqFhiEGVy0C9qo');
assert.strictEqual(km.N8N_GID, '1887124974');
assert.strictEqual(km.N8N_TAB, 'KM LAW Automated Signed Cases  n8n');
assert.ok(km.N8N_TAB.includes('Cases  n8n'), 'tab title keeps two spaces before n8n');
assert.strictEqual(km.SIGNED_CUTOFF, '2026-12-01');
assert.strictEqual(km.RETURNING_FROM, '2026-12-01');
assert.strictEqual(km.ALL_CASES_GID, '722868032');
assert.ok(fs.readFileSync('km.js', 'utf8').includes('OAUTH_REFRESH_TOKEN'));
assert.ok(fs.readFileSync('km.js', 'utf8').includes('fetchCsvOrValues'));

const n8nCsv = [
  'INTAKE CREATED DATE,CONVERSION DATE,FULL NAME,EMAIL,CAMPAIGN,ADSET,AD,CLIENT',
  '11/28/2026,11/30/2026,Madeline Bipemaco,bipemachomade145@gmail.com,23755558220,195098263843,805330795377,KM LAW',
  '12/2/2026,12/02/2026,Aidan Ruiz,aidanruiz120@gmail.com,23755558220,195098263843,805330795377,KM LAW',
  '12/1/2026,12/02/2026,Andrea Figueroa,drealove3086@yahoo.com,23755558220,195098263843,805330795377,KM LAW',
  '10/19/2026,10/19/2026,vize Rogers,Not in body,23755558220,195098263843,805330795377,KM LAW',
  '10/19/2026,10/19/2026,vize Rogers,Not in body,23755558220,195098263843,805330795377,KM LAW',
  '12/5/2026,12/09/2026,Chris Winters,chrismike.cw@gmail.com,23755558220,195098263843,805330795377,KM LAW',
  '12/5/2026,12/09/2026,Chris  Winters,chrismike.cw@gmail.com,23755558220,195098263843,805330795377,KM LAW',
  '12/8/2026,12/23/2026,Joseph Leek,josephleek@yahoo.com,23755558220,195098263843,805330795377,KM LAW',
  '12/21/2026,12/23/2026,Alejandra Bonilla,alejamaria0614@gmail.com,23755558220,195098263843,805330795377,KM LAW',
].join('\n');

const n8nAll = km.parseN8nCases(n8nCsv);
assert.strictEqual(n8nAll.length, 7, 'duplicate name + conversion date counts once');
assert.ok(n8nAll.some((c) => c.name === 'vize Rogers' && c.conversionDate === '2026-10-19'));
assert.strictEqual(n8nAll.filter((c) => /chris winters/i.test(c.name)).length, 1);

const n8nDec = km.parseN8nCases(n8nCsv, { since: km.SIGNED_CUTOFF });
assert.deepStrictEqual(n8nDec.map((c) => c.conversionDate + ' ' + c.name).sort(), [
  '2026-12-02 Aidan Ruiz',
  '2026-12-02 Andrea Figueroa',
  '2026-12-09 Chris Winters',
  '2026-12-23 Alejandra Bonilla',
  '2026-12-23 Joseph Leek',
]);
assert.ok(n8nDec.every((c) => c.conversionDate >= '2026-12-01'));
assert.ok(!n8nDec.some((c) => c.conversionDate === '2026-11-30'));

const historyCsv = [
  'KM LAW SIGNED CASES',
  'INTAKE CREATED DATE,CONVERSION DATE,FULL NAME,EMAIL,CAMPAIGN,ADSET,AD,CLIENT',
  ',11/4/2026,Ernest Cruse,crusephilly1960@gmail.com,,,,KM LAW',
  ',11/30/2026,Madeline Bipemaco,bipemachomade145@gmail.com,,,,KM LAW',
  '12/1/2026,12/2/2026,Andrea Figueroa,drealove3086@yahoo.com,,,,KM LAW',
  '12/5/2026,12/8/2026,Chris Winters,chrismike.cw@gmail.com,,,,KM LAW',
].join('\n');
const history = km.parseCases(historyCsv);
assert.strictEqual(history.length, 4);
const combined = km.combineSignedCases(history, n8nDec);
assert.strictEqual(combined.filter((c) => c.conversionDate < '2026-12-01').length, 2, 'November stays on ALL CLIENT CASES');
assert.strictEqual(combined.filter((c) => c.conversionDate >= '2026-12-01').length, 5, 'December comes from the n8n tab');
assert.ok(!combined.some((c) => c.name === 'Chris Winters' && c.conversionDate === '2026-12-08'), 'old December rows are not kept');
assert.ok(combined.some((c) => c.name === 'Chris Winters' && c.conversionDate === '2026-12-09'));
assert.strictEqual(combined.filter((c) => c.conversionDate.startsWith('2026-11')).length, 2);

// Column B is the conversion date even when the header text changes.
const colB = km.parseN8nCaseRows([
  ['Intake', 'Signed On', 'Person'],
  ['12/2/2026', '12/02/2026', 'Aidan Ruiz'],
  ['12/2/2026', '12/02/2026', 'Aidan Ruiz'],
], { since: '2026-12-01' });
assert.strictEqual(colB.length, 1);
assert.strictEqual(colB[0].conversionDate, '2026-12-02');

assert.strictEqual(overflow.OVERFLOW_DOC_ID, '1qjdiA-iVC1hN7VcnTfXxXh5zpYa4twCjj0vJ04VpZn8');
assert.strictEqual(overflow.OVERFLOW_GID, '1010840988');
const overflowCsv = [
  'ESSENTIALS,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
  'Month,Overflow Date (PT),Original Lead ID,First Name,Last Name,Phone,Email,State,Zip,Accident Type,Fault,Injured,Accident When,Has Attorney,Medical Treatment (30 days),Insurance,GHL Contact ID,Original Campaign,Reason,Contact Source,UTM Campaign,Moved To,Moved At (PT),Seconds to Move,Overflow Lead ID,Buyer,Buyer Response,Lead Status,Later Accepted by Original Buyer',
  '2026-11,2026-11-29 4:03:53 PM,dYbDKaIB8JeApcHI5Xys,Morgan,Lester,(304) 894-5170,morgan1104lester@gmail.com,PA,25871,Car accident,It was their fault,I have bad injuries,More than 18 months ago,No,Yes,Yes,2PxXxG84S1EyJN4Tv2Qc,KM Law (PA),Monthly cap,ARA - (Google),23755558220,Walker,,1,K1,,Accepted,,No',
  '2026-11,2026-11-29 8:43:48 PM,1hTEKqIB8JeApcHIK_4L,victoria,huff,(412) 814-2138,vickihuff65@gmail.com,PA,15631,Car accident,It was their fault,I have bad injuries,1–6 months ago,No,No,No,sv1tKcNPJwdJ37Mvv6nG,KM Law (PA),Monthly cap,ARA - (Google),23755558220,Walker,,0,K2,,Rejected (No buyers available),,Yes',
  '2026-11,2026-11-29 9:32:40 PM,w4zwKqIB8G-3h53l53D7,Jibrail,Jones,(267) 622-2232,jhaniseortiz04@gmail.com,PA,19138,Car accident,It was their fault,I have minor injuries,7–12 months ago,No,Yes,Yes,veVPzmKZLuLmiSFl6IUG,KM Law (PA),Monthly cap,ARA - (Google),23755558220,Walker,,0,K3,,Rejected (No buyers available),,Yes',
  '2026-12,2026-12-01 5:40:04 PM,HO5oNKIB8G-3h53lq_Hd,Carliss,Todd,(206) 371-0875,brothercole@comcast.net,WA,98168,Car Accident,It was their fault,I have bad injuries,1–6 months ago,Yes,Yes,,hZdEyBrwapM9jj1yXVoX,Sasoones (WA),Filter reject,Sasoones - ARA (Google) - WA,24446501257,Walker,,1,W1,,Accepted,,No',
  '2026-12,2026-12-02 9:41:01 PM,DURrOqIB8JeApcHIn6k6,Marvin,Gunn,(303) 385-7268,marvingunn25@gmail.com,PA,80204,Bicycle or Pedestrian Accident,It was their fault,I have bad injuries,8–30 days ago,No,Yes,Yes,xOfeAyTBshAMHPNNwFAO,KM Law (PA),Daily cap,ARA - (Google),23755558220,Walker,,0,K4,,Rejected (No buyers available),Qualified,No',
  '2026-12,2026-12-02 9:41:01 PM,DURrOqIB8JeApcHIn6k6,Marvin,Gunn,(303) 385-7268,marvingunn25@gmail.com,PA,80204,Bicycle or Pedestrian Accident,It was their fault,I have bad injuries,8–30 days ago,No,Yes,Yes,xOfeAyTBshAMHPNNwFAO,KM Law (PA),Daily cap,ARA - (Google),23755558220,Walker,,0,K4,,Rejected (No buyers available),Qualified,No',
].join('\n');
const ovLeads = overflow.parseOverflowCsv(overflowCsv);
assert.strictEqual(ovLeads.length, 2, 'WA overflow, later-accepted KM rows, and duplicate Marvin Gunn rows are dropped');
assert.ok(ovLeads.some((l) => l.name === 'Marvin Gunn' && l.date === '2026-12-02'));
assert.ok(ovLeads.some((l) => l.name === 'Morgan Lester' && l.date === '2026-11-29'));
assert.ok(!ovLeads.some((l) => /carliss|victoria|jibrail/i.test(l.name)));
assert.strictEqual(overflow.leadsByDate(ovLeads).get('2026-12-02'), 1);
assert.strictEqual(overflow.leadsByDate(ovLeads).get('2026-11-29'), 1);

const kmLeadRows = [
  ['Date', 'Name', 'Email', 'Phone', 'Contact Source', 'UTM Campaign', '', '', '', '', '', '', '', '', '', '', '', '', 'Lead Status'],
  ['2026-12-28 8:12:09', 'Mauryce Williams', 'maurycew3@gmail.com', '(814) 873-7697', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-28 16:43:49', 'Rose Roberts', 'ro19082@yahoo.com', '(610) 209-6744', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-28 17:30:57', 'Katrina Robinson', 'juliolugo290@gmail.com', '(856) 676-3356', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-28 19:26:17', 'Sakai Foster-bey', 'loveofdance100@gmail.com', '(516) 850-0665', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Disqualified'],
  ['2026-12-28 19:41:43', 'tgugtuy ghyugyu', 'hgyuguy@yahoo.com', '(262) 626-2626', 'ARA - (Google)', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Disqualified'],
  ['2026-12-28 21:39:45', 'Freddy Latham', 'tooslickjizzle321@iclock.com', '(412) 509-7548', 'mva survey - english', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-02 7:42:35', 'Aidan Ruiz', 'aidanruiz120@gmail.com', '(610) 957-8142', 'ARA - (Google)', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
];
assert.ok(km.isJunkKmLead('tgugtuy ghyugyu', 'hgyuguy@yahoo.com', '(262) 626-2626', ''));
assert.ok(!km.isJunkKmLead('Aidan Ruiz', 'aidanruiz120@gmail.com', '(610) 957-8142', ''), 'blank UTM alone is not junk');
assert.ok(!km.isJunkKmLead('Sakai Foster-bey', 'loveofdance100@gmail.com', '(516) 850-0665', '23755558220'), 'Disqualified with a campaign stays');
const kmPeople = km.peopleFromKmSheet(kmLeadRows);
assert.strictEqual(kmPeople.filter((p) => p.date === '2026-12-28').length, 5, 'Dec 28 keeps Sakai and drops tgugtuy');
assert.ok(kmPeople.some((p) => p.name === 'sakai foster-bey'));
assert.ok(!kmPeople.some((p) => /tgugtuy/.test(p.name)));
assert.ok(kmPeople.some((p) => p.name === 'aidan ruiz'), 'real blank-UTM lead stays');

// PR #47 split KM vs J Fine only. Overflow now joins the denominator.
assert.strictEqual(math.paLeadShare(4, 0, 'km'), 1);
assert.strictEqual(math.paLeadShare(4, 0, 'jfine'), 0);
assert.strictEqual(math.paLeadShare(7, 0, 'km', 1), 7 / 8);
assert.strictEqual(math.paLeadShare(7, 0, 'overflow', 1), 1 / 8);
assert.strictEqual(math.paLeadShare(4, 3, 'km', 0), 4 / 7);
assert.strictEqual(math.paLeadShare(4, 3, 'jfine', 0), 3 / 7);
assert.ok(Math.abs(math.paLeadShare(4, 3, 'km', 0) + math.paLeadShare(4, 3, 'jfine', 0) - 1) < 1e-12);

const paSpend = [
  { date: '2026-12-01', spend: 562.92 },
  { date: '2026-12-02', spend: 592.88 },
  { date: '2026-12-28', spend: 711.12 },
  { date: '2026-12-29', spend: 235.96 },
];
const kmLeads = [
  { date: '2026-12-01', leads: 4 },
  { date: '2026-12-02', leads: 7 },
  { date: '2026-12-28', leads: 5 },
  { date: '2026-12-29', leads: 2 },
];
const jf = new Map([['2026-12-28', 3], ['2026-12-29', 1]]);
const ov = new Map([['2026-12-02', 1]]);
const kmShare = math.paSharedSpend(paSpend, kmLeads, jf, 'km', ov);
const jfShare = math.paSharedSpend(paSpend, kmLeads, jf, 'jfine', ov);
const ovShare = math.paSharedSpend(paSpend, kmLeads, jf, 'overflow', ov);
assert.strictEqual(kmShare.find((r) => r.date === '2026-12-01').spend, 562.92, 'Dec 1 stays 100% KM');
assert.strictEqual(kmShare.find((r) => r.date === '2026-12-02').spend, 518.77);
assert.strictEqual(ovShare.find((r) => r.date === '2026-12-02').spend, 74.11);
assert.strictEqual(jfShare.find((r) => r.date === '2026-12-02').spend, 0);
assert.strictEqual(kmShare.find((r) => r.date === '2026-12-28').spend, 444.45);
assert.strictEqual(jfShare.find((r) => r.date === '2026-12-28').spend, 266.67);
assert.strictEqual(kmShare.find((r) => r.date === '2026-12-29').spend, 157.31);
assert.strictEqual(jfShare.find((r) => r.date === '2026-12-29').spend, 78.65);

const packCsv = [
  'Lead ID,Date received,Name,Phone,State,Case type,Status,Last contact,Notes',
  'P01-001,12/23/2026,Jade TEST,(610) 931-3172,,,New,,Email: jadeltest@gmail.com',
  'P01-002,12/21/2026,Joyboy Medialoudr,(716) 237-2886,,,New,,Email: cooper05@exampletest.net',
  'P01-003,12/28/2026,Eric Smith,(412) 352-4822,,,New,,Email: ericsmithsr8671@gmail.com',
  'P01-004,12/28/2026,George Anderson,(267) 262-9335,,,New,,Email: geojand73@gmail.com',
  'P01-005,12/28/2026,Veronica Bostic Johnson,(267) 679-0884,,,New,,Email: veronicabostic39johnson@gmail.com',
  'P01-006,12/29/2026,Barry Pugh,(267) 294-6799,,,New,,Email: nasirbuff56@gmail.com',
].join('\n');
const real = jfine.dedupePackLeads(jfine.parsePackCsv(packCsv, { name: 'Pack 01 - Dec26' }).filter((l) => !l.test));
assert.deepStrictEqual(real.map((l) => l.name).sort(), ['Barry Pugh', 'Eric Smith', 'George Anderson', 'Veronica Bostic Johnson']);
assert.ok(!real.some((l) => /jade test|joyboy/i.test(l.name)));

assert.ok(fs.readFileSync('server.js', 'utf8').includes('paOverflow.pollAll()'));
assert.ok(fs.readFileSync('km-public/index.html', 'utf8').includes('n8n tab'));
assert.ok(!fs.readFileSync('km.js', 'utf8').includes('Loudr Intakes'));

// Returning lead: the same email on ALL LEADS before the cutoff and again on KM Law (PA)
// after it counts on the later date. A second new-tab row for that return stays one lead.
// Junk with a blank campaign is still dropped before the combine.
const oldHeader = 'Date,Sub account,Name,Email,Phone,Contact Source (survey),UTM Campaign,UTM Content,UTM Medium,UTM Term,GHL Contact ID';
const oldRows = [oldHeader];
for (let i = 1; i <= 30; i++) {
  const day = String(i).padStart(2, '0');
  oldRows.push(`2026-09-${day},KM Law,Pre Cutoff ${i},pre${i}@example.com,415555${String(1000 + i).slice(-4)},,,,${i}`);
}
oldRows.push('2026-08-12,KM Law,Return Lead,return.lead@example.com,4155550199,,,,return-1');
oldRows.push('2026-08-13,KM Law,Earlier Return,earlier.return@example.com,4155550188,,,,return-0');
const returnTab = [
  ['Date', 'Name', 'Email', 'Phone', 'Contact Source', 'UTM Campaign', '', '', '', '', '', '', '', '', '', '', '', '', 'Lead Status'],
  ['2026-11-18 9:00:00', 'Earlier Return', 'earlier.return@example.com', '(415) 555-0188', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-27 9:00:00', 'Return Lead', 'return.lead@example.com', '(415) 555-0100', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-28 9:00:00', 'Return Lead', 'return.lead@example.com', '(415) 555-0100', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-28 10:00:00', 'Fresh Lead', 'fresh.lead@example.com', '(415) 555-0101', 'ARA - (Google)', '23755558220', '', '', '', '', '', '', '', '', '', '', '', '', 'Qualified'],
  ['2026-12-28 11:00:00', 'tgugtuy ghyugyu', 'hgyuguy@yahoo.com', '(262) 626-2626', 'ARA - (Google)', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Disqualified'],
];
const returned = km.nextLeadsDaily([], oldRows.join('\n'), returnTab);
assert.strictEqual(returned.reason, '');
const returnedDaily = new Map(returned.leadsDaily.map((r) => [r.date, r.leads]));
assert.strictEqual(returnedDaily.get('2026-08-12'), 1, 'pre-cutoff appearance stays');
assert.strictEqual(returnedDaily.get('2026-11-18') || 0, 0, 'a return before Dec 1 stays deduped');
assert.strictEqual(returnedDaily.get('2026-12-27'), 1, 'returning lead counts on the new-tab date');
assert.strictEqual(returnedDaily.get('2026-12-28'), 1, 'later duplicate of the return is not counted again, and junk stays out');
assert.ok(!km.peopleFromKmSheet(returnTab).some((p) => /tgugtuy/.test(p.name)));

console.log('km-check ok');
