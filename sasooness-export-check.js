// Live Export must not blank a tab, a timed-out source must keep its last rows, and WA leads
// after Nov 12 must resolve to Walker Agency WA or W2 WA with no duplicate people.
// Run: node sasooness-export-check.js
const assert = require('assert');
const { sheetWriteSteps } = require('./sheet-writer');
const { phone10 } = require('./csv-utils');
const { programOfLead } = require('./sasooness-public/program');
const {
  applyWaLeadSource, mergeLeads, buildWaOrigin, waExportLabel, retainSourceRows, settleSources, shouldReplaceLeads,
  WALKER_WA_CAMPAIGN_ID, WALKER_WA_CAMPAIGN_NAME, W2_WA_CAMPAIGN_ID, W2_WA_CAMPAIGN_NAME,
} = require('./sasooness');
const {
  isSignedStatus, isSignedCase, buildSummaryRows, buildLeadDetailRows, snapshotWritable, detailRowsWritable,
} = require('./sasooness-sheet-sync');

const WALKER_SOURCE = 'Agency 11. (W1) - Walker (WA Google)';
const W2_SOURCE = 'Sasoones - ARA (Google) - WA';

function sets() {
  return [
    { channel: 'OG', rows: [] },
    { channel: 'Lead Prosper AZ', rows: [] },
    { channel: 'Lead Prosper WA', rows: [] },
    { channel: 'OG WA', rows: [] },
  ];
}
function intakeRow(date, name, email, phone, source, utm, term) {
  return {
    Date: date, Name: name, Email: email, Phone: phone,
    'Lead Status': 'Qualified', 'Contact Source': source || '', 'UTM Campaign': utm || '', 'UTM Term': term || '',
  };
}

// --- 1. Sheet writes never clear the tab before the new rows exist ---
const steps = sheetWriteSteps('Agency Lead Details', [
  ['Date', 'Name'],
  ['2026-11-13', 'A'],
  ['2026-11-14', 'B'],
]);
assert.strictEqual(steps[0].op, 'write');
assert.strictEqual(steps[0].range, "'Agency Lead Details'!A1");
assert.ok(steps.slice(1).every((step) => step.op === 'clear'));
assert.ok(steps.some((step) => step.range === "'Agency Lead Details'!A4:ZZ10000"));
assert.ok(steps.some((step) => step.range === "'Agency Lead Details'!C1:ZZ3"));
assert.ok(!steps.some((step) => /!A1:ZZ/.test(step.range)), 'the whole tab is not cleared');
assert.deepStrictEqual(sheetWriteSteps('PPL Lead Details', []), []);
assert.deepStrictEqual(sheetWriteSteps('WA Invoice Report', null), []);

assert.strictEqual(snapshotWritable(null), false);
assert.strictEqual(snapshotWritable({ leads: [], partial: false }), false);
assert.strictEqual(snapshotWritable({ leads: [{ email: 'a@example.com' }], partial: true }), false);
assert.strictEqual(snapshotWritable({ leads: [{ email: 'a@example.com' }], partial: false }), true);
assert.strictEqual(detailRowsWritable([['Date', 'Name']]), false);
assert.strictEqual(detailRowsWritable([['Date', 'Name'], ['2026-11-13', 'A']]), true);

assert.strictEqual(isSignedStatus('Signed Up'), true);
assert.strictEqual(isSignedStatus('signed'), true);
assert.strictEqual(isSignedStatus('Retained'), true);
assert.strictEqual(isSignedStatus('Reviewing'), false);
assert.strictEqual(isSignedCase({ status: 'Signed Up' }), true);
assert.strictEqual(isSignedCase({ status: 'Referred', subStatus: 'Signed Up' }), true);
assert.strictEqual(isSignedCase({ status: 'Reviewing', subStatus: 'Left voicemail' }), false);

// --- 2. One source timing out keeps that source's last rows and does not blank the other ---
assert.deepStrictEqual(retainSourceRows([{ Email: 'kept@example.com' }], { ok: false, rows: [] }), {
  rows: [{ Email: 'kept@example.com' }], retained: true, missing: false,
});
assert.deepStrictEqual(retainSourceRows([{ Email: 'kept@example.com' }], { ok: true, rows: [] }), {
  rows: [{ Email: 'kept@example.com' }], retained: true, missing: false,
});
assert.strictEqual(retainSourceRows(null, { ok: false, rows: [] }).missing, true);
assert.strictEqual(shouldReplaceLeads({ intakeOk: true, rowsOk: true, intakePartial: true, trackerIncomplete: false, haveLeads: true }), false);
assert.strictEqual(shouldReplaceLeads({ intakeOk: true, rowsOk: true, intakePartial: false, trackerIncomplete: false, haveLeads: true }), true);
assert.strictEqual(shouldReplaceLeads({ intakeOk: false, rowsOk: true, intakePartial: false, trackerIncomplete: false, haveLeads: true }), false);

function hang() { return new Promise(() => {}); }

async function checkPartialSources() {
  const first = await settleSources([
    { key: 'check:og', channel: 'OG', fetch: async () => [{ Email: 'og@example.com' }], timeout: 1000 },
    { key: 'check:wa', channel: 'OG WA', fetch: hang, timeout: 40 },
  ]);
  assert.strictEqual(first.partial, true);
  assert.strictEqual(first.sets[0].rows[0].Email, 'og@example.com');
  assert.strictEqual(first.sets[1].missing, true);
  assert.strictEqual(first.sets[1].rows.length, 0);

  await settleSources([
    { key: 'check:wa', channel: 'OG WA', fetch: async () => [{ Email: 'wa@example.com', 'UTM Campaign': W2_WA_CAMPAIGN_ID }], timeout: 1000 },
  ]);
  const kept = await settleSources([
    { key: 'check:og', channel: 'OG', fetch: async () => [{ Email: 'og2@example.com' }], timeout: 1000 },
    { key: 'check:wa', channel: 'OG WA', fetch: hang, timeout: 40 },
  ]);
  assert.strictEqual(kept.partial, false);
  assert.strictEqual(kept.sets[0].rows[0].Email, 'og2@example.com');
  assert.strictEqual(kept.sets[1].retained, true);
  assert.strictEqual(kept.sets[1].rows[0].Email, 'wa@example.com');
  assert.strictEqual(kept.sets[1].rows[0]['UTM Campaign'], W2_WA_CAMPAIGN_ID);

  const emptied = await settleSources([
    { key: 'check:wa', channel: 'OG WA', fetch: async () => [], timeout: 1000 },
  ]);
  assert.strictEqual(emptied.partial, false);
  assert.strictEqual(emptied.sets[0].retained, true);
  assert.strictEqual(emptied.sets[0].rows[0].Email, 'wa@example.com');
}

// --- 3. Walker vs W2 after Nov 12, including Sasoones (WA), with no duplicate people ---
const intake = sets();
intake[2].rows.push(
  intakeRow('2026-11-12', 'Old Walker', 'old.walker@example.com', '(206) 555-0112', WALKER_SOURCE, WALKER_WA_CAMPAIGN_ID, '100'),
  intakeRow('2026-11-14', 'Gap Walker', 'gap.walker@example.com', '(206) 555-1114', WALKER_SOURCE, WALKER_WA_CAMPAIGN_ID, '101'),
);
intake[3].rows.push(
  intakeRow('2026-11-13', 'Gap W2', 'gap.w2@example.com', '(206) 555-1113', W2_SOURCE, W2_WA_CAMPAIGN_ID, '200'),
  intakeRow('2026-11-20', 'Blank Then', 'blank.then@example.com', '(206) 555-1120', '', '', ''),
  intakeRow('2026-12-03', 'Only Intake', 'only.intake@example.com', '(206) 555-1003', '', '', ''),
);
const waRows = [
  intakeRow('2026-12-04', 'Blank Then', 'BLANK.THEN@example.com', '206-555-1120', W2_SOURCE, W2_WA_CAMPAIGN_ID, '555666777888'),
  intakeRow('2026-12-05', 'Walker New', 'walker.new@example.com', '(206) 555-1205', WALKER_SOURCE, WALKER_WA_CAMPAIGN_ID, '111222333444'),
  intakeRow('2026-12-05', 'Walker New Dup', 'walker.new.dup@example.com', '2065551205', WALKER_SOURCE, WALKER_WA_CAMPAIGN_ID, '111222333444'),
  intakeRow('2026-12-06', 'W2 New', 'w2.new@example.com', '(206) 555-1206', W2_SOURCE, W2_WA_CAMPAIGN_ID, '300'),
];
const applied = applyWaLeadSource(intake, waRows);
assert.strictEqual(applied.applied, true);
assert.strictEqual(applied.added, 2);
assert.strictEqual(applied.dropped, 1);
const blank = intake[3].rows.find((row) => row.Email === 'blank.then@example.com');
assert.ok(blank);
assert.strictEqual(blank['UTM Campaign'], W2_WA_CAMPAIGN_ID);
assert.strictEqual(blank['Contact Source'], W2_SOURCE);
assert.ok(!intake[2].rows.concat(intake[3].rows).some((row) => /only\.intake@/i.test(row.Email)));
assert.ok(!intake[2].rows.concat(intake[3].rows).some((row) => /walker\.new\.dup@/i.test(row.Email)));

const crm = [{
  'Full Name': 'Walker New',
  Email: 'walker.new@example.com',
  'Mobile Phone': '(206) 555-1205',
  'Created Date': '12/5/2026',
  Status: 'Signed Up',
  'Marketing Source': 'LS045',
  State: 'WA',
  'State Case Location': 'WA',
  _tracker: 'Lead Tracker WA',
}];
const merged = mergeLeads(intake, crm);
assert.strictEqual(merged.length, 6, 'six WA people, the Dec 3 intake-only row and the phone duplicate are not extra leads');

function assertUnique(leads) {
  const emails = new Set();
  const phones = new Set();
  for (const lead of leads) {
    const email = String(lead.email || '').trim().toLowerCase();
    const phone = phone10(lead.phone);
    assert.ok(!email || !emails.has(email), 'duplicate email ' + email);
    assert.ok(!phone || !phones.has(phone), 'duplicate phone ' + phone);
    if (email) emails.add(email);
    if (phone) phones.add(phone);
  }
}
assertUnique(merged);

const ads = new Map([['111222333444', 'Hook Ad'], ['555666777888', 'W2 Ad']]);
const presented = merged.map((lead) => {
  assert.strictEqual(programOfLead(lead), 'ppl');
  const origin = buildWaOrigin(null, lead, (id) => id, ads);
  return { ...lead, campaign: origin.campaignName || '', origin };
});
assertUnique(presented);

for (const lead of presented) {
  if (lead.utmCampaign === WALKER_WA_CAMPAIGN_ID) {
    assert.strictEqual(lead.origin.campaignId, WALKER_WA_CAMPAIGN_ID);
    assert.strictEqual(lead.origin.campaignName, WALKER_WA_CAMPAIGN_NAME);
    assert.strictEqual(waExportLabel(lead), 'Walker Agency WA');
  } else if (lead.utmCampaign === W2_WA_CAMPAIGN_ID) {
    assert.strictEqual(lead.origin.campaignId, '', 'W2 stays an own-campaign lead');
    assert.strictEqual(lead.origin.campaignName, W2_WA_CAMPAIGN_NAME);
    assert.strictEqual(waExportLabel(lead), 'W2 WA');
  } else {
    assert.fail('lead ' + lead.email + ' has no WA campaign');
  }
  assert.ok(lead.origin.campaignName, 'blank campaign ' + lead.email);
  assert.notStrictEqual(waExportLabel(lead), 'OG WA');
  assert.notStrictEqual(waExportLabel(lead), 'Original WA');
}

const walkerLeads = presented.filter((lead) => waExportLabel(lead) === 'Walker Agency WA');
const walkerDates = walkerLeads.map((lead) => lead.createdDate).sort();
assert.ok(walkerDates.includes('2026-11-12'));
assert.ok(walkerDates.some((date) => date > '2026-11-12'), 'Walker Agency WA continues after Nov 12');
assert.ok(presented.some((lead) => lead.createdDate === '2026-11-13' && waExportLabel(lead) === 'W2 WA'));
assert.ok(presented.some((lead) => lead.createdDate === '2026-11-14' && lead.channel === 'Lead Prosper WA' && waExportLabel(lead) === 'Walker Agency WA'));

const walkerNew = presented.find((lead) => lead.email === 'walker.new@example.com');
assert.strictEqual(walkerNew.status, 'Signed Up');
assert.strictEqual(walkerNew.source, 'crm');
assert.strictEqual(walkerNew.contactSource, WALKER_SOURCE);
assert.strictEqual(walkerNew.utmCampaign, WALKER_WA_CAMPAIGN_ID);
assert.strictEqual(walkerNew.origin.adId, '111222333444');
assert.strictEqual(walkerNew.origin.adName, 'Hook Ad');
assert.strictEqual(walkerNew.channel, 'OG WA');

const detail = buildLeadDetailRows(presented);
const byEmail = new Map(detail.rows.slice(1).map((row) => [row[2], row]));
assert.strictEqual(byEmail.get('walker.new@example.com')[6], WALKER_WA_CAMPAIGN_NAME);
assert.strictEqual(byEmail.get('walker.new@example.com')[8], WALKER_SOURCE);
assert.strictEqual(byEmail.get('walker.new@example.com')[9], 'Walker Agency WA');
assert.strictEqual(byEmail.get('gap.w2@example.com')[6], W2_WA_CAMPAIGN_NAME);
assert.strictEqual(byEmail.get('gap.w2@example.com')[9], 'W2 WA');
assert.strictEqual(byEmail.get('w2.new@example.com')[9], 'W2 WA');
assert.ok(detail.signedRowIndices.length >= 1);

const summary = buildSummaryRows(presented, 'ppl', {
  leads: presented,
  walker: { spendDaily: [], leadsDaily: [], campaigns: [] },
  campaignSpend: [],
});
const signedRow = summary.find((row) => row[0] === 'Signed Cases');
assert.strictEqual(signedRow[1], 1);

checkPartialSources().then(() => {
  console.log('sasooness-export-check: non-blanking writes, last-known-good sources, WA campaigns after Nov 12, Signed Up counted');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
