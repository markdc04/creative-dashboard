// Sasoones (AZ) fills original-campaign and Walker AZ leads from 2026-12-11 without
// dropping rows the OG tab, Lead Prosper AZ tab, or Lead Tracker AZ already have.
// Dec 16 is the reported miss: 4 original + 2 Walker, and the 2 Walker were already
// showing, so they must not be counted twice. Faith Matus Batopis is a Lead Tracker
// AZ row on 12/14 and is not on the new tab.
const assert = require('assert');
const { applyAzLeadSource, mergeLeads, AZ_CUTOFF, AZ_LEADS_GID, AZ_LEADS_TAB } = require('./sasooness');
const { programOfLead } = require('./sasooness-public/program');

assert.strictEqual(AZ_CUTOFF, '2026-12-11');
assert.strictEqual(AZ_LEADS_GID, '2114654340');
assert.strictEqual(AZ_LEADS_TAB, 'Sasoones (AZ)');
assert.strictEqual(programOfLead({ channel: 'OG' }), 'agency');
assert.strictEqual(programOfLead({ channel: 'Lead Prosper AZ' }), 'agency');

const ORIGINAL = 'Sasoones - ARA (Google) - AZ';
const WALKER = 'Agency 7. (W1) - Walker (AZ Google)';

function sets(og, partner) {
  return [
    { channel: 'OG', rows: og || [] },
    { channel: 'Lead Prosper AZ', rows: partner || [] },
    { channel: 'Lead Prosper WA', rows: [] },
    { channel: 'OG WA', rows: [] },
  ];
}
function az(date, name, email, phone, source, extra) {
  return Object.assign({
    Date: date,
    Name: name,
    Email: email,
    Phone: phone,
    'Contact Source': source,
    'Lead Status': 'Qualified',
    'UTM Campaign': /walker/i.test(source) ? '24028650401' : '24089607499',
    'UTM Content': '200378321659',
    'UTM Medium': 'cpc',
    'UTM Term': '824752639619',
  }, extra || {});
}

const nora = {
  Date: '2026-12-14', Name: 'Nora Existing', Email: 'nora.existing@example.com', Phone: '(480) 555-0140',
  'Lead Status': 'Client', 'Contact Source': ORIGINAL, 'UTM Campaign': '24089607499',
};
const casey = {
  Date: '2026-12-16', Name: 'Casey Walker', Email: 'casey.walker.dec16a@example.com', Phone: '(602) 555-0101',
  'Lead Status': 'Qualified', 'Contact Source': WALKER,
};
const drew = {
  Date: '2026-12-16', Name: 'Drew Walker', Email: 'drew.walker.dec16b@example.com', Phone: '(602) 555-0102',
  'Lead Status': 'Qualified', 'Contact Source': WALKER,
};
const sam = {
  Date: '2026-12-14', Name: 'Sam Existing', Email: 'sam.existing@example.com', Phone: '(480) 555-0141',
  'Lead Status': 'Qualified', 'Contact Source': WALKER,
};
const faith = {
  'Full Name': 'Faith Matus Batopis',
  Email: 'faith.matus.batopis@example.com',
  'Mobile Phone': '(480) 555-0199',
  'Created Date': '12/14/2026',
  Status: 'Signed Up',
  State: 'AZ',
  'State Case Location': 'AZ',
  _tracker: 'Lead Tracker AZ',
};

const intake = sets([nora], [casey, drew, sam]);
const trackerAz = [faith];
const trackerBefore = JSON.stringify(trackerAz);
const azRows = [
  az('2026-12-10', 'Too Early', 'too.early@example.com', '(602) 555-0001', ORIGINAL),
  az('2026-12-11 18:34:03', 'Brenda Example', 'brenda.example@example.com', '(831) 540-7002', ORIGINAL),
  az('2026-12-12', 'myles example', 'myles.example@example.com', '(713) 299-4986', WALKER.toLowerCase()),
  az('2026-12-14', 'Nora Existing', 'NORA.EXISTING@example.com', '4805550140', ORIGINAL, { 'Lead Status': 'Qualified' }),
  az('12/14/2026', 'Sam Existing', 'sam.existing@example.com', '(480) 555-0141', WALKER),
  az('12/16/2026', 'Aria One', 'aria.one.dec16@example.com', '(602) 555-0103', ORIGINAL),
  az('2026-12-16 15:04:00', 'Aria One', 'ARIA.ONE.DEC16@example.com', '6025550103', ORIGINAL),
  az('2026-12-16', 'Aria Two', 'aria.two.dec16@example.com', '(602) 555-0104', ORIGINAL),
  az('2026-12-16', 'Aria Three', 'aria.three.dec16@example.com', '(602) 555-0105', ORIGINAL),
  az('2026-12-16', 'Aria Four', 'aria.four.dec16@example.com', '(602) 555-0106', ORIGINAL),
  az('2026-12-16', 'Casey Walker', 'CASEY.WALKER.DEC16A@example.com', '602-555-0101', WALKER),
  az('2026-12-16', 'Drew Walker', 'drew.walker.dec16b@example.com', '(602) 555-0102', WALKER),
  az('2026-12-17', 'Emilia Example', 'emilia.example@example.com', '(928) 509-9467', ORIGINAL),
  az('2026-12-17', 'Same Phone', 'same.phone@example.com', '9285099467', ORIGINAL),
];

const applied = applyAzLeadSource(intake, azRows);
assert.strictEqual(applied.applied, true);
assert.strictEqual(applied.added, 7);
assert.strictEqual(applied.skipped, 6);
assert.strictEqual(JSON.stringify(trackerAz), trackerBefore, 'Lead Tracker AZ rows are not dropped');
assert.ok(intake[0].rows.includes(nora), 'post-cutoff OG row stays');
assert.strictEqual(nora['Lead Status'], 'Client', 'an existing OG row is not replaced');
assert.ok(intake[1].rows.includes(sam));
assert.ok(intake[1].rows.includes(casey));
assert.ok(intake[1].rows.includes(drew));

const og = intake[0].rows;
const lp = intake[1].rows;
assert.ok(!og.concat(lp).some((r) => /too\.early@/i.test(r.Email)));
assert.strictEqual(og.filter((r) => r.Date === '2026-12-16' || r.Date === '12/16/2026').length, 4);
assert.strictEqual(lp.filter((r) => String(r.Date).slice(0, 10) === '2026-12-16').length, 2);

const dec16 = og.concat(lp).filter((r) => String(r.Date).slice(0, 10) === '2026-12-16' || r.Date === '12/16/2026');
assert.strictEqual(dec16.length, 6, 'Dec 16 is 4 original + 2 Walker');
assert.strictEqual(dec16.filter((r) => og.includes(r)).length, 4);
assert.strictEqual(dec16.filter((r) => lp.includes(r)).length, 2);

const brenda = og.find((r) => r.Email === 'brenda.example@example.com');
assert.ok(brenda);
assert.strictEqual(brenda.Date, '2026-12-11');
assert.strictEqual(brenda['Lead Status'], 'Qualified');
assert.strictEqual(brenda['Contact Source'], ORIGINAL);
assert.strictEqual(brenda['UTM Campaign'], '24089607499');
assert.strictEqual(brenda['UTM Term'], '824752639619');
assert.strictEqual(brenda['UTM Medium'], 'cpc');
assert.strictEqual(brenda['UTM Content'], '200378321659');
assert.ok(lp.some((r) => r.Email === 'myles.example@example.com' && /walker/i.test(r['Contact Source'])));
assert.ok(og.every((r) => !/walker/i.test(r['Contact Source'] || '')));
assert.ok(lp.every((r) => /walker/i.test(r['Contact Source'] || '')));

const { phone10 } = require('./csv-utils');
function assertUnique(rows) {
  const emails = new Set();
  const phones = new Set();
  for (const row of rows) {
    const email = String(row.Email || row.email || '').trim().toLowerCase();
    const phone = phone10(row.Phone || row.phone);
    assert.ok(!email || !emails.has(email), 'duplicate email ' + email);
    assert.ok(!phone || !phones.has(phone), 'duplicate phone ' + phone);
    if (email) emails.add(email);
    if (phone) phones.add(phone);
  }
}
assertUnique(og.concat(lp));

const merged = mergeLeads(intake, trackerAz);
const faithLeads = merged.filter((l) => l.name === 'Faith Matus Batopis');
assert.strictEqual(faithLeads.length, 1);
assert.strictEqual(faithLeads[0].createdDate, '2026-12-14');
assert.strictEqual(faithLeads[0].status, 'Signed Up');
assert.strictEqual(faithLeads[0].source, 'crm');
assert.strictEqual(faithLeads[0].tracker, 'Lead Tracker AZ');
assert.strictEqual(programOfLead(faithLeads[0]), 'agency');

const mergedDec16 = merged.filter((l) => l.createdDate === '2026-12-16');
assert.strictEqual(mergedDec16.length, 6);
assert.strictEqual(mergedDec16.filter((l) => l.channel === 'OG').length, 4);
assert.strictEqual(mergedDec16.filter((l) => l.channel === 'Lead Prosper AZ').length, 2);
assert.ok(mergedDec16.every((l) => programOfLead(l) === 'agency'));
assertUnique(merged.map((l) => ({ Email: l.email, Phone: l.phone })));

// The same person on both Lead Tracker AZ and Sasoones (AZ) stays one lead, and the
// tracker status wins.
const both = sets([], []);
applyAzLeadSource(both, [az('2026-12-14', 'Faith Matus Batopis', 'faith.matus.batopis@example.com', '(480) 555-0199', ORIGINAL)]);
const bothMerged = mergeLeads(both, [faith]);
const bothFaith = bothMerged.filter((l) => /faith matus batopis/i.test(l.name));
assert.strictEqual(bothFaith.length, 1);
assert.strictEqual(bothFaith[0].status, 'Signed Up');
assert.strictEqual(bothFaith[0].source, 'crm');
assert.strictEqual(bothFaith[0].createdDate, '2026-12-14');
assert.strictEqual(bothFaith[0].channel, 'OG');

// Same normalized name and email merge even when the tracker and intake phones differ.
// Two different names that share an email and have different phones stay separate.
const samePersonIntake = sets([], []);
applyAzLeadSource(samePersonIntake, [az('2026-12-21', 'Alex Rivera', 'alex.rivera@example.com', '(480) 555-0144', ORIGINAL)]);
const samePersonTracker = [{
  'Full Name': 'Alex  Rivera', Email: 'alex.rivera@example.com', 'Mobile Phone': '(480) 555-0191',
  'Created Date': '2026-12-21', Status: 'New', 'Marketing Source': 'LS004', _tracker: 'Lead Tracker AZ',
}];
const samePerson = mergeLeads(samePersonIntake, samePersonTracker);
assert.strictEqual(samePerson.length, 1, 'same name and email merge across different phones');
assert.strictEqual(samePerson[0].source, 'crm');
assert.strictEqual(programOfLead(samePerson[0]), 'agency');

const sharedEmail = mergeLeads(sets([], []), [
  { 'Full Name': 'Jordan Hale', Email: 'shared.inbox@example.com', 'Mobile Phone': '(480) 555-0161', 'Created Date': '2026-12-21', Status: 'Signed Up', 'Marketing Source': 'LS004', _tracker: 'Lead Tracker AZ' },
  { 'Full Name': 'Casey Nguyen', Email: 'shared.inbox@example.com', 'Mobile Phone': '(480) 555-0162', 'Created Date': '2026-12-21', Status: 'Signed Up', 'Marketing Source': 'LS004', _tracker: 'Lead Tracker AZ' },
]);
assert.strictEqual(sharedEmail.length, 2, 'different people sharing an email stay separate');

const earlierSamePerson = mergeLeads(sets([], []), [
  { 'Full Name': 'Alex Rivera', Email: 'alex.rivera@example.com', 'Mobile Phone': '(480) 555-0191', 'Created Date': '2026-12-10', Status: 'New', 'Marketing Source': 'LS004', _tracker: 'Lead Tracker AZ' },
]);
const earlierIntake = sets([az('2026-12-10', 'Alex Rivera', 'alex.rivera@example.com', '(480) 555-0144', ORIGINAL)], []);
assert.strictEqual(mergeLeads(earlierIntake, [
  { 'Full Name': 'Alex Rivera', Email: 'alex.rivera@example.com', 'Mobile Phone': '(480) 555-0191', 'Created Date': '2026-12-10', Status: 'New', 'Marketing Source': 'LS004', _tracker: 'Lead Tracker AZ' },
]).length, 2, 'before Dec 15, different phones still keep the old contradiction rule');
assert.strictEqual(earlierSamePerson.length, 1);

assert.strictEqual(programOfLead({ channel: 'OG', contactSource: 'Sasoones - ARA (Google) - AZ', createdDate: '2026-12-21' }), 'agency');
assert.strictEqual(programOfLead({ channel: 'OG', campaign: 'W2 AZ - Sasooness', createdDate: '2026-12-21' }), 'agency');
assert.strictEqual(programOfLead({
  channel: 'OG',
  createdDate: '2026-12-24',
  origin: { contactSource: 'Sasoones - ARA (Google) - WA' },
  campaign: 'W2 WA - Sasooness - 11 07 26',
}), 'wa-tagged');
assert.strictEqual(programOfLead({
  channel: 'OG',
  createdDate: '2026-12-01',
  origin: { contactSource: 'Sasoones - ARA (Google) - WA' },
  campaign: 'W2 WA - Sasooness - 11 07 26',
}), 'agency', 'a WA tag before Dec 15 stays on the earlier invoice');
// From Dec 15, a repeat counts again only when the earlier lead is more than 30 days back.
const returning = sets([
  az('2026-11-09', 'Return Lead', 'return.lead@example.com', '(480) 555-0130', ORIGINAL),
], []);
applyAzLeadSource(returning, [az('2026-12-18', 'Return Lead', 'return.lead@example.com', '(480) 555-0130', ORIGINAL)]);
const returningMerged = mergeLeads(returning, [{
  'Full Name': 'Return Lead', Email: 'return.lead@example.com', 'Mobile Phone': '(480) 555-0130',
  'Created Date': '2026-12-18', Status: 'New', 'Marketing Source': 'LS004', _tracker: 'Lead Tracker AZ',
}]);
assert.strictEqual(returningMerged.length, 2, 'a repeat after more than 30 days counts as a new lead');
assert.ok(returningMerged.some((l) => l.createdDate === '2026-11-09'));
assert.ok(returningMerged.some((l) => l.createdDate === '2026-12-18' && programOfLead(l) === 'agency'));

const withinWindow = sets([
  az('2026-12-18', 'Soon Lead', 'soon.lead@example.com', '(480) 555-0131', ORIGINAL),
], []);
applyAzLeadSource(withinWindow, [az('2026-12-19', 'Soon Lead', 'soon.lead@example.com', '(480) 555-0131', ORIGINAL)]);
assert.strictEqual(mergeLeads(withinWindow, []).length, 1, 'a repeat within 30 days stays one lead');

const earlierRepeat = sets([
  az('2026-10-01', 'Old Lead', 'old.lead@example.com', '(480) 555-0132', ORIGINAL),
], []);
applyAzLeadSource(earlierRepeat, [az('2026-12-14', 'Old Lead', 'old.lead@example.com', '(480) 555-0132', ORIGINAL)]);
assert.strictEqual(earlierRepeat[0].rows.length, 1, 'before Dec 15, a later repeat is still dropped');

assert.strictEqual(programOfLead({ channel: 'OG WA', campaign: 'W2 WA - Sasooness - 11 07 26' }), 'ppl');
assert.strictEqual(programOfLead({ channel: 'Lead Prosper WA' }), 'ppl');

const untouched = sets([{ Date: '2026-12-14', Name: 'Stays', Email: 'stays@example.com', Phone: '(480) 555-0177', 'Lead Status': 'New' }], []);
const none = applyAzLeadSource(untouched, [{ Date: '2026-12-01', Name: 'Before', Email: 'before@example.com', Phone: '(480) 555-0178', 'Contact Source': ORIGINAL }]);
assert.strictEqual(none.applied, false);
assert.strictEqual(none.added, 0);
assert.strictEqual(untouched[0].rows.length, 1);
assert.strictEqual(untouched[0].rows[0]['Lead Status'], 'New');
assert.deepStrictEqual(applyAzLeadSource(sets(), null), { applied: false, added: 0, skipped: 0 });

console.log('sasooness-az-check: Dec 16 = 6 (4 OG + 2 Walker); Faith Matus Batopis kept; no duplicate email or phone');
