// Sasooness Law Group, APC — a client-specific view combining their leads (a CRM export plus
// three intake tabs, one per lead source) with their ad spend per campaign (Google, filtered out
// of the main tracker's already-fetched spend; Meta, from the shared export) and per-campaign
// lead counts (from the UTM tags on the ALL LEADS tab).
const https = require('https');
const { pickOrigin } = require('./origin-match');
const { csvUrl, fetchText, parseCSV, parseCSVRows, num, toISODate, phone10 } = require('./csv-utils');
const math = require('./shared/client-math');
const { metaDailyFor, metaCampaignDailyFor, metaAdCampaignsFor } = require('./meta-spend');

// Intake workbook — one tab per lead source:
//   OG              leads from the main landing page (the paid-ad campaigns)
//   Lead Prosper AZ leads bought via Walker Agency's AZ lead flow, some of which go to Sasooness
//   Lead Prosper WA Sasooness's pay-per-lead (PPL) model
//   OG WA           WA leads from our own Google campaign (W2 WA), counted in the PPL (WA) program
const INTAKE_DOC_ID = '1syy62rEp85sIQoM8D69C7btrs1TsXV_NeOb8QkUWJd8';
const INTAKE_TABS = [
  { channel: 'OG', gid: '0' },
  { channel: 'Lead Prosper AZ', gid: '691201289' },
  { channel: 'Lead Prosper WA', gid: '541453763' },
  { channel: 'OG WA', gid: '171826738' },
];
// "Walker PPL Leads - loudrnwcpa", tab "Sasoones (WA)" — the same workbook km.js reads.
// The tab starts 2026-12-02. From that day it is the WA lead source; the Lead Prosper WA
// and OG WA intake tabs still supply every earlier day. Rows are deduped by email or phone
// so a person already counted (Lisa Moss, 2026-11-21) is not added again. Same OAuth read
// as km.js, with the public CSV as a fallback.
const WA_LEADS_DOC_ID = '1yu4UlX3wwe11NZvDO1RZ2S5vFMAcGHTOISRNVULq1l0';
const WA_LEADS_GID = '403097557';
const WA_LEADS_TAB = 'Sasoones (WA)';
const WA_CUTOFF = '2026-12-02';
// Same workbook, tab "Sasoones (AZ)". The OG intake tab ends 2026-12-10 and Lead Tracker AZ
// stopped updating after 2026-12-14, while this tab has every AZ lead from 2026-12-11.
// A Walker contact source joins Lead Prosper AZ (so the shared-spend split still applies);
// every other source, including "Sasoones - ARA (Google) - AZ", joins OG. People already on
// an intake tab are not added again, and nothing already loaded is removed.
const AZ_LEADS_GID = '2114654340';
const AZ_LEADS_TAB = 'Sasoones (AZ)';
const AZ_CUTOFF = '2026-12-11';
// Same workbook. These tabs hold WAGENCY leads that were routed to Walker instead of
// Sasooness (disqualified or otherwise not posted on Sasoones (WA)). They count as
// generated, not as sent.
const WAGENCY_EXTRA_GIDS = [
  { name: 'Loudrnwcpa Campaign', gid: '1608741441' },
  { name: 'Walker OS', gid: '0' },
];

// CRM-tracked leads with case management detail (Status/SubStatus/Case Type/Signed Up Date).
const LEADS_B_DOC_ID = '1lQLiBZRZ93cgc1KVCFbgHT_EoCibGvjwOstkQ6runG8';
// AZ and WA are separate tabs now. Both are required. An empty, short, or renamed
// tab is a hard failure: we log it and the dashboard shows a warning.
const LEAD_TRACKERS = [
  { gid: '1001225302', title: 'Lead Tracker AZ', minRows: 100 },
  { gid: '743794308', title: 'Lead Tracker WA', minRows: 20 },
];
const TRACKER_HEADERS = ['Full Name', 'Created Date', 'Status', 'Signed Up Date', 'Marketing Source', 'Email'];
// Same workbook's "2026" tab: the weekly report Sasooness reads (contacts, ad spend, signed,
// signed referrals per week). Jan–Aug is one AZ block; from September it's AZ on the left and WA
// on the right. The client's own dashboard takes its numbers from here so they match the sheet.
const WEEKLY_GID = '0';
const WEEKLY_YEAR = 2026;

// The workbook whose ALL LEADS tab tags every lead with the UTM campaign it came from.
const WORKBOOK_ID = '1rYN9P0oVlEwlxpk53ZqDDGIcZ9154bm-k709KUMIT_A';
const ALL_LEADS_GID = '1706081278';
// The workbook's Sasooness tab holds the contract's monthly ad budget and marketing fee; the ALL
// CLIENT CASES tab lists Sasooness's signed cases, marking the ones that later dropped.
const SASOONESS_TAB_GID = '1617897274';
const ALL_CASES_GID = '722868032';

// Walker Agency's master lead log. Agency and PPL leads are Walker campaign leads that get passed
// on to Sasooness, so this is where each one's contact source, Google campaign and ad are recorded
// (UTM Campaign = Google campaign ID, UTM Term = Google ad ID). Read by tab name.
const WALKER_DOC_ID = '1vKenNfW_B8c_438CeF7LukFPNqzPjflJTFo9zB_3Knw';
const WALKER_LOG_TAB = 'Walker agency ppl 6 states';
// The "6 states" tab above is meant to be a rollup of the per-state intake tabs below, but it
// silently drops some rows (confirmed: 3 leads present on "Sasoones WA" with full UTM data never
// made it into the rollup, so they showed no Campaign/Ad/CPL on the dashboard even though their
// raw data was intact). Read directly as well and unioned with the rollup so a dropped row still
// resolves. Same column layout as the rollup tab (Contact Source/UTM Campaign/UTM Term/etc, just
// in a different column order), so parseWalkerLog() works on these unchanged.
const WALKER_STATE_TABS = ['Sasoones AZ', 'Sasoones WA'];

// Loose on purpose: the same client is spelled "Sasooness" and "Sassooness" across campaigns.
const CAMPAIGN_PATTERN = /sas+oo?n/i;

// CRM marketing-source code for a lead that never matched an intake tab. Every lead on the
// OG intake tab carries LS004, so a CRM-only LS004 lead is still OG. LS045 is the Washington
// source, but it does not get an OG WA channel: that channel is the intake tab, and the WA
// lead count is those tabs only. A CRM-only LS045 case in Washington is a WA signed case
// (see programOfSigned) and stays an Agency lead.
const SOURCE_CODES = { LS004: 'OG' };

let cache = {
  leads: [], googleDaily: [], metaDaily: [], googleCampaignDaily: [], metaCampaignDaily: [],
  weekly: [], trackerRows: [],
  campaignTags: { byEmail: new Map(), byPhone: new Map() }, schedule: [], droppedEmails: new Set(), walkerLog: [], agencySpend: [], adNames: new Map(), campaignNames: new Map(), adCampaign: new Map(), metaAdCampaigns: new Map(), wagencyDaily: [], trackerWarnings: [], trackerStatus: [], updatedAt: null, lastError: null,
};

// Signed is Status alone (column I on the Lead Tracker CRM sheet) — SubStatus (column J) holds
// unrelated things like call-attempt counts and rejection reasons, never a real signed marker,
// per the user directly checking the live sheet (2026-11-04). An earlier version of this also
// checked SubStatus for "Signed Up"/"Client", based on a one-time count that's since turned out
// to not hold up against the live data.
// Only Lead Tracker's own "Signed Up" counts (per the user, 2026-11-04: Lead Tracker is the
// source of truth for signed cases). The intake tabs' "Client" lead status no longer counts —
// it disagreed with Lead Tracker on several leads (Referred/Dropped there, "Client" on intake).
function statusIs(v, target) { return (v || '').trim() === target; }
function isSigned(l) {
  return l.source === 'crm' && statusIs(l.status, 'Signed Up');
}
function normEmail(v) { return String(v || '').trim().toLowerCase(); }
function normName(v) { return String(v || '').trim().toLowerCase().replace(/\s+/g, ' '); }
function isWaLead(l) {
  return !!(l && (l.channel === 'Lead Prosper WA' || l.channel === 'OG WA' || l.tracker === 'Lead Tracker WA'));
}
// Invoice 3 starts on this day. The same-name merge applies only when both rows
// are on or after it, so earlier invoices keep the previous phone-contradiction rule.
const AZ_RULES_FROM = '2026-12-15';
// From AZ_RULES_FROM, the same phone or email is a duplicate only inside this window.
// A later AZ lead after more than 30 days counts again. The same submission on two
// source sheets is still one lead, because those dates fall inside the window.
const AZ_REPEAT_DAYS = 30;
function daysApart(a, b) {
  if (!a || !b) return null;
  const ms = Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z');
  if (!isFinite(ms)) return null;
  return Math.abs(Math.round(ms / 86400000));
}
function azRepeatIsNew(laterDate, earlierDate) {
  if (!laterDate || laterDate < AZ_RULES_FROM || !earlierDate) return false;
  const gap = daysApart(laterDate, earlierDate);
  return gap != null && gap > AZ_REPEAT_DAYS;
}

// "test" or "tst" as a word or the start of a word, in the name, email, or notes.
// "loudr" counts when it sits next to one of those, which is how the internal
// test rows are named ("test loudr", "Jim Loudr Test Lead").
function looksLikeTest(...vals) {
  const blob = vals.filter((v) => v != null && String(v).trim()).join(' ');
  // "test" as a word or a prefix ("TEST", "testss"). "tst" only as its own word,
  // so an email like tstyles@ is not treated as a test.
  if (/\btest/i.test(blob)) return true;
  if (/\btst\b/i.test(blob)) return true;
  return /\bloudr\b/i.test(blob) && /\b(test|tst)\b/i.test(blob);
}

// Reads use the dashboard's read-only Sheets credential, same exchange as km.js.
let waToken = null, waTokenExpiry = 0;
function waAccessToken() {
  if (waToken && Date.now() < waTokenExpiry - 60000) return Promise.resolve(waToken);
  const body = new URLSearchParams({
    client_id: process.env.OAUTH_CLIENT_ID, client_secret: process.env.OAUTH_CLIENT_SECRET,
    refresh_token: process.env.OAUTH_REFRESH_TOKEN, grant_type: 'refresh_token',
  }).toString();
  return new Promise((resolve, reject) => {
    const req = https.request('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!json.access_token) return reject(new Error('token refresh failed'));
          waToken = json.access_token; waTokenExpiry = Date.now() + (json.expires_in || 3600) * 1000;
          resolve(waToken);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('token request timed out')));
    req.end(body);
  });
}
function waGetJson(url) {
  return waAccessToken().then((t) => new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { Authorization: 'Bearer ' + t } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (res.statusCode >= 400) return reject(new Error('sheets ' + res.statusCode + ': ' + ((json.error && json.error.message) || '')));
          resolve(json);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(90000, () => req.destroy(new Error('sheets request timed out')));
  }));
}
function rowsFromValues(values) {
  const rows = values || [];
  if (!rows.length) return [];
  const headers = (rows[0] || []).map((h) => String(h || '').trim());
  return rows.slice(1).filter((row) => (row || []).some((cell) => String(cell || '').trim())).map((row) => {
    const obj = {};
    headers.forEach((h, i) => { if (h) obj[h] = row[i] == null ? '' : String(row[i]); });
    return obj;
  });
}
// Same objects parseCSV() builds from the public CSV export: trimmed headers and cells, blank
// rows dropped, missing cells as ''. Sheets API rows are already split, so this is the OAuth
// side of that parse. Lead Tracker columns (both tabs, row 1): Contact, Month, Created Date,
// Case Type, Full Name, Mobile Phone, Email, Marketing Source, Status, SubStatus,
// State Case Location, State, Signed Up Date, Severity Level, Opportunity Id.
function sheetValuesToRows(values) {
  const rows = values || [];
  if (!rows.length) return [];
  const headers = (rows[0] || []).map((h) => String(h == null ? '' : h).trim());
  return rows.slice(1)
    .filter((row) => (row || []).some((cell) => String(cell == null ? '' : cell).trim() !== ''))
    .map((row) => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = String((row || [])[idx] == null ? '' : (row || [])[idx]).trim(); });
      return obj;
    });
}
const cachedTabRanges = new Map();
function fetchWalkerTabValues(gid, fallbackTab) {
  const key = String(gid);
  const rangeReady = cachedTabRanges.has(key)
    ? Promise.resolve(cachedTabRanges.get(key))
    : waGetJson(`https://sheets.googleapis.com/v4/spreadsheets/${WA_LEADS_DOC_ID}?fields=${encodeURIComponent('sheets.properties')}`).then((meta) => {
      const found = (meta.sheets || []).find((s) => String(((s || {}).properties || {}).sheetId) === key);
      const title = (found && found.properties && found.properties.title) || fallbackTab;
      const range = `'${String(title).replace(/'/g, "''")}'!A:S`;
      cachedTabRanges.set(key, range);
      return range;
    });
  return rangeReady.then((range) => waGetJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${WA_LEADS_DOC_ID}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`
  ).then((j) => rowsFromValues(j.values || [])));
}
// OAuth first (the workbook is not always shared publicly), then the public CSV. fetchText
// retries throttled and HTML responses; the caller keeps the last good rows when both fail.
async function fetchWalkerTabRows(gid, fallbackTab) {
  if (process.env.OAUTH_CLIENT_ID && process.env.OAUTH_REFRESH_TOKEN) {
    try { return await fetchWalkerTabValues(gid, fallbackTab); }
    catch (err) { console.warn(`[${new Date().toISOString()}] ${fallbackTab} OAuth read failed (${err.message}) — trying the public CSV`); }
  }
  const text = await fetchText(csvUrl(gid, WA_LEADS_DOC_ID));
  if (!text || text.trimStart().startsWith('<')) throw new Error(fallbackTab + ' CSV is not readable');
  return parseCSV(text);
}
function fetchWaLeadRows() { return fetchWalkerTabRows(WA_LEADS_GID, WA_LEADS_TAB); }
function fetchAzLeadRows() { return fetchWalkerTabRows(AZ_LEADS_GID, AZ_LEADS_TAB); }
let lastAzLeadRows = null;
// Contact Source on this tab is "Sasoones - ARA (Google) - WA", our own Google campaign,
// which is the OG WA channel. A Lead Prosper source would stay Lead Prosper WA.
// WAGENCY rows stay on that same channel so the invoice lead count does not move;
// the campaign id and contact source ride along so they are not counted as W2.
function waChannelOf(row) {
  return /lead prosper/i.test(row['Contact Source'] || '') ? 'Lead Prosper WA' : 'OG WA';
}
function isWagencyRow(row) { return math.isWagencySource(row); }
// From WA_CUTOFF, the Sasoones (WA) tab replaces the two WA intake tabs. Earlier intake rows
// stay. A new-tab row whose email or phone is already on one of those earlier rows is the
// same person (Lisa Moss) and is not added again.
function applyWaLeadSource(intakeSets, waRows) {
  const fresh = (waRows || []).map((r) => ({ ...r, _date: toISODate(r['Date'] || r.Date) })).filter((r) => r._date && r._date >= WA_CUTOFF);
  if (!fresh.length) return { applied: false, added: 0, dropped: 0 };
  const seenEmail = new Set();
  const seenPhone = new Set();
  let dropped = 0;
  for (const set of intakeSets) {
    if (set.channel !== 'Lead Prosper WA' && set.channel !== 'OG WA') continue;
    const keep = [];
    for (const row of set.rows) {
      const date = toISODate(row['Date']);
      if (date && date >= WA_CUTOFF) { dropped++; continue; }
      keep.push(row);
      const email = normEmail(row['Email']);
      const phone = phone10(row['Phone']);
      if (email) seenEmail.add(email);
      if (phone) seenPhone.add(phone);
    }
    set.rows = keep;
  }
  const byChannel = new Map(intakeSets.map((s) => [s.channel, s]));
  let added = 0;
  fresh.sort((a, b) => a._date.localeCompare(b._date) || String(a.Name || a['Name'] || '').localeCompare(String(b.Name || b['Name'] || '')));
  for (const row of fresh) {
    const email = normEmail(row['Email'] || row.Email);
    const phone = phone10(row['Phone'] || row.Phone);
    if ((email && seenEmail.has(email)) || (phone && seenPhone.has(phone))) continue;
    const channel = waChannelOf(row);
    const set = byChannel.get(channel);
    if (!set) continue;
    set.rows.push({
      Date: row._date,
      Name: row['Name'] || row.Name || '',
      Email: row['Email'] || row.Email || '',
      Phone: row['Phone'] || row.Phone || '',
      'Lead Status': row['Lead Status'] || '',
      'Reason for Rejection': '',
      'Opportunity ID (Lead Docket)': '',
      'Contact Source': row['Contact Source'] || '',
      'UTM Campaign': row['UTM Campaign'] || '',
    });
    if (email) seenEmail.add(email);
    if (phone) seenPhone.add(phone);
    added++;
  }
  return { applied: true, added, dropped };
}

// Contact Source "Agency 7. (W1) - Walker (AZ Google)" is the Walker partner flow.
// "Sasoones - ARA (Google) - AZ" and anything else without "walker" is the original campaign.
function azChannelOf(row) {
  const source = row['Contact Source'] || row.contactSource || '';
  return /walker/i.test(source) ? 'Lead Prosper AZ' : 'OG';
}
function azIntakeRow(row) {
  const out = {
    Date: row._date,
    Name: row['Name'] || row.Name || '',
    Email: row['Email'] || row.Email || '',
    Phone: row['Phone'] || row.Phone || '',
    'Lead Status': row['Lead Status'] || '',
    'Reason for Rejection': row['Reason for Rejection'] || '',
    'Opportunity ID (Lead Docket)': row['Opportunity ID (Lead Docket)'] || '',
    'Contact Source': row['Contact Source'] || '',
    'UTM Campaign': row['UTM Campaign'] || '',
    'UTM Term': row['UTM Term'] || '',
  };
  for (const key of Object.keys(row)) {
    if (/^utm\b/i.test(key) && out[key] == null) out[key] = row[key] || '';
  }
  return out;
}
// From AZ_CUTOFF, Sasoones (AZ) fills AZ leads the OG and Lead Prosper AZ tabs no longer
// receive. Unlike the WA tab, it does not replace those tabs: a row already loaded stays,
// including OG and Lead Prosper AZ rows dated on or after the cutoff. Lead Tracker AZ is
// merged later and is not touched here, so a tracker-only row (Faith Matus Batopis,
// 2026-12-14) stays. A new-tab row whose email or phone is already loaded is the same
// person and is not added again, unless the new row is on or after Dec 15 and the
// earlier row is more than 30 days before it.
function applyAzLeadSource(intakeSets, azRows) {
  const fresh = (azRows || []).map((r) => ({ ...r, _date: toISODate(r['Date'] || r.Date) })).filter((r) => r._date && r._date >= AZ_CUTOFF);
  if (!fresh.length) return { applied: false, added: 0, skipped: 0 };
  const seenEmail = new Map();
  const seenPhone = new Map();
  const remember = (map, key, date) => {
    if (!key) return;
    const prev = map.get(key);
    if (!prev || (date && date > prev)) map.set(key, date || '');
  };
  const blocked = (map, key, date) => {
    if (!key || !map.has(key)) return false;
    return !azRepeatIsNew(date, map.get(key));
  };
  for (const set of intakeSets || []) {
    for (const row of set.rows || []) {
      const date = toISODate(row['Date'] || row.Date);
      remember(seenEmail, normEmail(row['Email'] || row.Email), date);
      remember(seenPhone, phone10(row['Phone'] || row.Phone), date);
    }
  }
  const byChannel = new Map((intakeSets || []).map((s) => [s.channel, s]));
  let added = 0;
  let skipped = 0;
  fresh.sort((a, b) => a._date.localeCompare(b._date) || String(a.Name || a['Name'] || '').localeCompare(String(b.Name || b['Name'] || '')));
  for (const row of fresh) {
    const email = normEmail(row['Email'] || row.Email);
    const phone = phone10(row['Phone'] || row.Phone);
    if (blocked(seenEmail, email, row._date) || blocked(seenPhone, phone, row._date)) { skipped++; continue; }
    const set = byChannel.get(azChannelOf(row));
    if (!set) { skipped++; continue; }
    set.rows.push(azIntakeRow(row));
    remember(seenEmail, email, row._date);
    remember(seenPhone, phone, row._date);
    added++;
  }
  return { applied: true, added, skipped };
}

// WAGENCY leads per day. `generated` is every matching row on Sasoones (WA) plus the
// Loudrnwcpa Campaign and Walker OS tabs. `sent` is the Sasoones (WA) rows that the
// intake dedupe keeps: a person already on a WA intake row before WA_CUTOFF (Joseph
// Humiston, 2026-11-06) is not sent again. Disqualified is not a reason to drop a row.
function wagencyDayCounts(waRows, extraRows, intakeSets) {
  const seenEmail = new Set();
  const seenPhone = new Set();
  for (const set of intakeSets || []) {
    if (set.channel !== 'Lead Prosper WA' && set.channel !== 'OG WA') continue;
    for (const row of set.rows) {
      const date = toISODate(row.Date || row['Date']);
      if (date && date >= WA_CUTOFF) continue;
      const email = normEmail(row.Email || row['Email']);
      const phone = phone10(row.Phone || row['Phone']);
      if (email) seenEmail.add(email);
      if (phone) seenPhone.add(phone);
    }
  }
  const byDate = new Map();
  const seenPerson = new Set();
  function add(date, field) {
    const cur = byDate.get(date) || { date, generated: 0, sent: 0 };
    cur[field]++;
    byDate.set(date, cur);
  }
  function consider(row, canSend) {
    if (!isWagencyRow(row)) return;
    const date = toISODate(row.Date || row['Date'] || row._date);
    if (!date) return;
    const email = normEmail(row.Email || row['Email']);
    const phone = phone10(row.Phone || row['Phone']);
    const key = date + '|' + (email || '') + '|' + (phone || '');
    if (seenPerson.has(key)) return;
    seenPerson.add(key);
    add(date, 'generated');
    if (!canSend) return;
    const dup = (email && seenEmail.has(email)) || (phone && seenPhone.has(phone));
    if (!dup) add(date, 'sent');
  }
  for (const row of waRows || []) consider(row, true);
  for (const row of extraRows || []) consider(row, false);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
async function fetchWagencyExtraRows() {
  const lists = await Promise.all(WAGENCY_EXTRA_GIDS.map(async (tab) => {
    try {
      const text = await fetchText(csvUrl(tab.gid, WA_LEADS_DOC_ID));
      if (!text || text.trimStart().startsWith('<')) return [];
      return parseCSV(text);
    } catch (err) {
      console.warn(`[${new Date().toISOString()}] ${tab.name} read failed (${err.message}) — WAGENCY generated count omits that tab`);
      return [];
    }
  }));
  return lists.flat();
}

// The same person often turns up under two emails (a work and a personal one) with one phone
// number, so people are matched on email OR phone. When two records are the same person the one
// with the most case detail is kept (a signed case beats a plain lead), and every email seen for
// them is remembered so their campaign tag can still be found.
function mergeLeads(intakeSets, rowsB) {
  const people = [];
  const byEmail = new Map();
  const byPhone = new Map();
  // Lead Tracker's record always beats an intake-tab one, so its Status is the one shown.
  const rank = (l) => (isSigned(l) ? 2 : l.source === 'crm' ? 1 : 0);

  function indexLead(map, key, lead) {
    if (!key) return;
    const list = map.get(key) || [];
    if (!list.includes(lead)) list.push(lead);
    map.set(key, list);
  }
  function forgetLead(map, lead) {
    for (const [key, list] of map) {
      const next = list.filter((item) => item !== lead);
      if (next.length) map.set(key, next);
      else map.delete(key);
    }
  }
  function repeatBlocksMerge(lead, existing) {
    if (!existing || isWaLead(lead) || isWaLead(existing)) return false;
    const later = lead.createdDate > existing.createdDate ? lead.createdDate : existing.createdDate;
    const earlier = lead.createdDate > existing.createdDate ? existing.createdDate : lead.createdDate;
    return azRepeatIsNew(later, earlier);
  }
  function emailFits(lead, candidate, phone) {
    if (!candidate) return false;
    const sameName = !!(normName(lead.name) && normName(candidate.name) === normName(lead.name)
      && lead.createdDate >= AZ_RULES_FROM && candidate.createdDate >= AZ_RULES_FROM);
    const contradicted = phone && phone10(candidate.phone) && phone10(candidate.phone) !== phone && !sameName;
    return !contradicted && !repeatBlocksMerge(lead, candidate);
  }
  function place(lead) {
    const phone = phone10(lead.phone);
    const emailCandidates = lead.email ? (byEmail.get(lead.email) || []) : [];
    // A matching email doesn't make these the same person when both sides also carry a real,
    // different phone number and the names differ — that's a reused email, not a duplicate.
    // Two different signed clients were entered with the same email and different phones, so
    // a name mismatch still distrusts the email. The same normalized name and email is one
    // person even when the tracker and the intake tab stored different phone numbers.
    const emailMatch = emailCandidates.find((candidate) => emailFits(lead, candidate, phone)) || null;
    const emailContradicted = !emailMatch && emailCandidates.some((candidate) => {
      const sameName = !!(normName(lead.name) && normName(candidate.name) === normName(lead.name)
        && lead.createdDate >= AZ_RULES_FROM && candidate.createdDate >= AZ_RULES_FROM);
      return phone && phone10(candidate.phone) && phone10(candidate.phone) !== phone && !sameName;
    });
    const phoneMatch = phone ? (byPhone.get(phone) || []).find((candidate) => !repeatBlocksMerge(lead, candidate)) || null : null;
    const existing = emailMatch || phoneMatch;
    if (!existing) {
      lead.emails = lead.email ? [lead.email] : [];
      people.push(lead);
      // Don't register a contradicted email — leave it pointing at the person it
      // actually (probably) belongs to, so a third row sharing this same bad email doesn't merge
      // with this one instead.
      if (lead.email && !emailContradicted) indexLead(byEmail, lead.email, lead);
      if (phone) indexLead(byPhone, phone, lead);
      return lead;
    }
    // Same person: keep the richer record, but never lose the channel, IDs, emails or phone.
    const keep = rank(lead) > rank(existing) ? lead : existing;
    const other = keep === lead ? existing : lead;
    if (keep === lead) {
      lead.emails = existing.emails;
      people[people.indexOf(existing)] = lead;
    }
    if (lead.email && !keep.emails.includes(lead.email)) keep.emails.push(lead.email);
    if (!keep.channel) keep.channel = other.channel;
    if (!keep.opportunityId) keep.opportunityId = other.opportunityId;
    if (!keep.phone) keep.phone = other.phone;
    if (!keep.name || keep.name.toLowerCase() === 'no name') keep.name = other.name;
    if (!keep.email) keep.email = other.email;
    // The dashboard decides PPL vs Agency from these. The kept row is usually the CRM one
    // and already has them; if it doesn't, the other CRM row's values still have to survive.
    if (!keep.marketingSource) keep.marketingSource = other.marketingSource;
    if (!keep.state) keep.state = other.state;
    if (!keep.caseLocation) keep.caseLocation = other.caseLocation;
    // The Sasoones (WA) tab's campaign survives when the CRM row is the one kept,
    // so a WAGENCY lead is not later counted as W2.
    if (!keep.contactSource) keep.contactSource = other.contactSource;
    if (!keep.utmCampaign) keep.utmCampaign = other.utmCampaign;
    if (!keep.tabDate) keep.tabDate = other.tabDate;
    if (!keep.tracker) keep.tracker = other.tracker;
    if (!keep.signedUpDate) keep.signedUpDate = other.signedUpDate;
    forgetLead(byEmail, existing);
    forgetLead(byPhone, existing);
    if (keep !== existing) {
      forgetLead(byEmail, keep);
      forgetLead(byPhone, keep);
    }
    for (const e of keep.emails) indexLead(byEmail, e, keep);
    const kp = phone10(keep.phone); if (kp) indexLead(byPhone, kp, keep);
    if (phone) indexLead(byPhone, phone, keep);
    return keep;
  }

  for (const r of rowsB) {
    const email = normEmail(r['Email']);
    if (!email && !phone10(r['Mobile Phone'])) continue;
    const notes = [r['SubStatus'], r['Notes'], r['Note'], r['Contact']].filter(Boolean).join(' ');
    if (looksLikeTest(r['Full Name'], r['Email'], notes)) continue;
    place({
      email,
      name: r['Full Name'] || '',
      phone: r['Mobile Phone'] || '',
      createdDate: toISODate(r['Created Date']),
      signedUpDate: toISODate(r['Signed Up Date']),
      caseType: r['Case Type'] || '',
      status: r['Status'] || '',
      subStatus: r['SubStatus'] || '',
      state: r['State'] || '',
      caseLocation: r['State  Case Location'] || r['State Case Location'] || '',
      severity: r['Severity Level'] || '',
      caseGrade: r['Case Grade'] || '',
      marketingSource: r['Marketing Source'] || '',
      // How the lead reached out — "Email" or "IB Call" (inbound call) — only tracked on the CRM
      // sheet's own "Contact" column, not on the intake tabs.
      contactMethod: r['Contact'] || '',
      opportunityId: '',
      channel: '',
      source: 'crm',
      tracker: r._tracker || '',
    });
  }
  for (const { channel, rows } of intakeSets) {
    for (const r of rows) {
      const email = normEmail(r['Email']);
      if (!email && !phone10(r['Phone'])) continue;
      // A test row is not a real lead. Reason for Rejection used to be the only
      // check; the name and email carry the same marker ("Pauline TEST", "roms tst").
      if (looksLikeTest(r['Name'], r['Email'], r['Reason for Rejection'], r['Lead Status'], r['Notes'])) continue;
      place({
        email,
        name: r['Name'] || '',
        phone: r['Phone'] || '',
        createdDate: toISODate(r['Date']),
        signedUpDate: '',
        caseType: '',
        status: r['Lead Status'] || '',
        subStatus: r['Reason for Rejection'] || '',
        state: '',
        caseLocation: '',
        severity: '',
        caseGrade: '',
        marketingSource: '',
        opportunityId: r['Opportunity ID (Lead Docket)'] || '',
        channel,
        source: 'intake',
        contactSource: r['Contact Source'] || '',
        utmCampaign: String(r['UTM Campaign'] || '').trim(),
        tabDate: toISODate(r['Date']),
      });
    }
  }
  const leads = people;
  for (const l of leads) {
    if (l.channel) continue;
    const mapped = SOURCE_CODES[String(l.marketingSource || '').trim().toUpperCase()];
    if (mapped) l.channel = mapped;
  }
  return leads;
}

// Called by the main server's own poll with its already-fetched, already-joined per-day-per-ad
// rows — filtered down to Sasooness's Google campaigns and re-aggregated by day and by campaign.
function updateGoogleSpend(rows) {
  const byDate = new Map();
  const byCampaign = new Map();
  for (const r of rows) {
    if (r.platform !== 'GOOGLE' || !CAMPAIGN_PATTERN.test(r.campaignName || '')) continue;
    byDate.set(r.date, (byDate.get(r.date) || 0) + r.spend);
    const key = r.campaignName + '|' + r.date;
    const cur = byCampaign.get(key) || { campaign: r.campaignName, campaignId: r.campaignId || '', date: r.date, spend: 0 };
    cur.spend += r.spend;
    byCampaign.set(key, cur);
  }
  const round = (n) => Math.round(n * 100) / 100;
  // Names for the IDs Walker's log carries, and Walker's own agency campaigns' daily spend.
  const adNames = new Map(), campaignNames = new Map(), adCampaign = new Map(), agency = new Map();
  for (const r of rows) {
    if (r.platform !== 'GOOGLE') continue;
    if (r.adId && r.adName) adNames.set(String(r.adId), r.adName);
    if (r.campaignId && r.campaignName) campaignNames.set(String(r.campaignId), r.campaignName);
    // Some ALL LEADS rows carry the ad (UTM Term) but not its campaign (UTM Campaign blank) —
    // recoverable since every ad belongs to exactly one campaign, same source as adNames above.
    if (r.adId && r.campaignName) adCampaign.set(String(r.adId), r.campaignName);
    if (/agency/i.test(r.campaignName || '') && r.campaignId) {
      const key = r.campaignId + '|' + r.date;
      agency.set(key, { campaignId: String(r.campaignId), date: r.date, spend: (agency.get(key)?.spend || 0) + r.spend });
    }
  }
  cache.adNames = adNames;
  cache.campaignNames = campaignNames;
  cache.adCampaign = adCampaign;
  cache.agencySpend = [...agency.values()].map((r) => ({ ...r, spend: round(r.spend) }));
  cache.googleDaily = [...byDate.entries()].map(([date, spend]) => ({ date, spend: round(spend) })).sort((a, b) => (a.date < b.date ? -1 : 1));
  cache.googleCampaignDaily = [...byCampaign.values()].map((r) => ({ ...r, spend: round(r.spend) }));
  cache.updatedAt = Date.now();
}

// The UTM campaign tag for each lead on the ALL LEADS tab, by email (earliest entry wins), so
// every lead in the merged list can be tied to the campaign that produced it.
function parseCampaignTags(csv) {
  const byEmail = new Map();
  const byPhone = new Map();
  const seen = new Map(); // earliest date per key, so the earliest entry wins
  for (const r of parseCSV(csv)) {
    if (!CAMPAIGN_PATTERN.test(r['Sub account'] || '')) continue;
    const date = toISODate(r['Date']);
    const email = normEmail(r['Email']);
    const phone = phone10(r['Phone']);
    if (!date || (!email && !phone)) continue;
    const tag = { utm: (r['UTM Campaign'] || '').trim(), source: (r['Contact Source (survey)'] || '').trim(), term: (r['UTM Term'] || '').trim() };
    if (email && (!seen.has('e' + email) || date < seen.get('e' + email))) { seen.set('e' + email, date); byEmail.set(email, tag); }
    if (phone && (!seen.has('p' + phone) || date < seen.get('p' + phone))) { seen.set('p' + phone, date); byPhone.set(phone, tag); }
  }
  return { byEmail, byPhone };
}


// The Sasooness tab lists each month with its ad budget and marketing fee side by side:
//   Jan | $10,000.00 | $6,000.00   ...   May | $20,000.00 | $12,000.00
// so look for a month name followed by two dollar amounts. A month typed twice (the sheet has July
// twice) counts once, first entry wins. The sheet doesn't state a year; months run in order from
// the contract's start, so the year advances whenever the month number steps back.
const MONTHS = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
// A month cell can also carry a day ("Sep 21") to mark a rate change partway through that month
// (e.g. a budget bump effective the 21st) rather than a new flat figure for the whole month — a
// second row for the same month with a day is a segment, not a duplicate ("month typed twice"
// still only applies to two rows with the same month AND no day, or the same day).
// The current sheet puts the contract in a small table whose header is "Month, Budget".
// The month cell is a date (01/01/2026), and only the ad budget is filled in. The marketing
// fee used to sit in the next column ($6,000 beside a $10,000 budget, $12,000 beside $20,000),
// which is 60% of the budget. When that column is absent, the fee is still 60% of the budget
// so the Sasooness page and the Overview keep the same contract.
const FEE_SHARE_OF_BUDGET = 0.6;
function monthCell(cell) {
  const text = (cell || '').trim();
  const named = /^([A-Za-z]+)(?:\s+(\d{1,2}))?$/.exec(text);
  if (named && MONTHS[named[1].toLowerCase()]) return { m: MONTHS[named[1].toLowerCase()], day: named[2] ? Number(named[2]) : 1, year: null };
  const iso = toISODate(text);
  if (!iso) return null;
  return { m: Number(iso.slice(5, 7)), day: Number(iso.slice(8, 10)) || 1, year: Number(iso.slice(0, 4)) };
}
function parseSchedule(csv) {
  const rows = parseCSVRows(csv);
  const seen = new Map();
  const order = [];
  const add = (m, day, year, budget, fee) => {
    if (!(budget > 0) || fee < 0) return;
    const key = (year || 0) + '.' + m + '.' + day;
    if (seen.has(key)) return;
    seen.set(key, { budget, fee, m, day, year });
    order.push(key);
  };
  // Headered table: Month | Budget | (optional fee). Stops at the first non-month so the
  // daily spend dates elsewhere on the tab are not read as monthly budgets.
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length - 1; c++) {
      if (!/^month$/i.test((rows[r][c] || '').trim()) || !/budget/i.test((rows[r][c + 1] || '').trim())) continue;
      for (let i = r + 1; i < rows.length; i++) {
        const when = monthCell(rows[i][c]);
        if (!when) break;
        const budget = num(rows[i][c + 1]);
        const feeCell = rows[i][c + 2];
        const fee = feeCell != null && /\$/.test(String(feeCell)) ? num(feeCell) : budget * FEE_SHARE_OF_BUDGET;
        add(when.m, when.day, when.year, budget, fee);
      }
    }
  }
  // Older layout: a month name with the budget and the fee in the next two cells.
  if (!order.length) {
    for (const row of rows) {
      for (let c = 0; c < row.length - 2; c++) {
        const when = monthCell(row[c]);
        if (!when || when.year || !/\$/.test(row[c + 1] || '') || !/\$/.test(row[c + 2] || '')) continue;
        add(when.m, when.day, null, num(row[c + 1]), num(row[c + 2]));
        break;
      }
    }
  }
  let year = 2026, prev = 0;
  const withYear = order.map((key) => {
    const item = seen.get(key);
    let y = item.year;
    if (!y) {
      if (item.m < prev) year++;
      prev = item.m;
      y = year;
    }
    return { month: y + '-' + String(item.m).padStart(2, '0'), day: item.day, budget: item.budget, fee: item.fee };
  });
  return withYear.sort((a, b) => (a.month === b.month ? a.day - b.day : a.month < b.month ? -1 : 1));
}

// Signed cases that later dropped are marked DROPPED where the conversion date would be. The
// Sasooness block is columns J-S of ALL CLIENT CASES (other clients sit either side of it).
function parseDropped(csv) {
  const out = new Set();
  for (const r of parseCSVRows(csv).slice(2)) {
    const block = r.slice(9, 19);
    const email = normEmail(block[3]);
    if (email && /dropped/i.test(block[0] || '') && !toISODate(block[0])) out.add(email);
  }
  return out;
}

// One entry per row of Walker's lead log, reduced to what the origin tables need. Some rows have
// a correct Contact Source (e.g. "Agency 11. (W1) - Walker (WA Google)") but a blank UTM Campaign
// — left as-is, those rows silently vanish from every campaign's daily lead count, undercounting
// it. Since each Contact Source maps to one campaign ID everywhere else it appears, a blank
// campaign ID is backfilled from that source's most common ID, so every logged lead is counted.
function parseWalkerLog(csv) {
  const rows = parseCSV(csv);
  const bySource = new Map(); // source -> Map(campaignId -> count)
  for (const r of rows) {
    const source = (r['Contact Source'] || '').trim();
    const campaignId = (r['UTM Campaign'] || '').trim();
    if (!source || !campaignId) continue;
    if (!bySource.has(source)) bySource.set(source, new Map());
    const m = bySource.get(source);
    m.set(campaignId, (m.get(campaignId) || 0) + 1);
  }
  const modeCampaignFor = new Map(); // source -> its most common campaign ID
  for (const [source, counts] of bySource) {
    let best = null, bestN = 0;
    for (const [id, n] of counts) if (n > bestN) { best = id; bestN = n; }
    modeCampaignFor.set(source, best);
  }

  return rows.map((r) => {
    const source = (r['Contact Source'] || '').trim();
    let campaignId = (r['UTM Campaign'] || '').trim();
    if (!campaignId && source && modeCampaignFor.has(source)) campaignId = modeCampaignFor.get(source);
    return {
      date: toISODate(r['Date']),
      email: normEmail(r['Email']),
      phone: phone10(r['Phone']),
      source,
      campaignId,
      adId: (r['UTM Term'] || '').trim(),
      status: (r['Accurate Status'] || r['Status'] || '').trim(),
    };
  }).filter((r) => r.date && (r.email || r.phone));
}

// Where an Agency/PPL lead came from, from Walker's log. A person can be logged more than once (a
// re-entry tagged "dup" appears on the day the lead is passed on), so the row used is the one dated
// the day the lead reached Sasooness; failing that, the latest row before that day; failing that,
// the earliest row.
function walkerOrigin(lead, byEmail, byPhone) {
  const hits = [];
  for (const e of lead.emails || [lead.email]) if (byEmail.has(e)) hits.push(...byEmail.get(e));
  const p = phone10(lead.phone);
  if (p && byPhone.has(p)) hits.push(...byPhone.get(p));
  if (!hits.length) return null;
  // Same-day submission first, else the latest one before the lead reached Sasooness, else the
  // closest after — the shared rules in origin-match.js.
  const first = pickOrigin(lead, hits);
  if (!first) return null;
  return {
    walkerDate: first.date,
    contactSource: first.source,
    campaignId: first.campaignId,
    campaignName: cache.campaignNames.get(first.campaignId) || '',
    adId: first.adId,
    adName: cache.adNames.get(first.adId) || '',
    walkerStatus: first.status,
  };
}

// One entry per week row on the 2026 tab, e.g. "Oct 5 - 11" → 2026-10-05..2026-10-11. A row's
// left block (columns A–H) is AZ/Agency; when column J also holds a week label, J–Q is WA/PPL.
// Header, TOTAL and invoiced rows don't match the week pattern, so they're skipped.
const WEEK_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function parseWeekLabel(label) {
  const m = /^([A-Za-z]+)\.?\s+(\d{1,2})\s*-\s*(\d{1,2})$/.exec(String(label || '').trim());
  if (!m) return null;
  const mo = WEEK_MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
  if (!mo) return null;
  const iso = (d) => WEEKLY_YEAR + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  return { start: iso(m[2]), end: iso(m[3]) };
}
// The 2026 tab repeats a header each month, and a "CONTACTED LEADS" column was
// inserted, so the metric columns are not at fixed offsets. Read them by header
// text. The left block is Agency (AZ). A second block, when present, is PPL (WA).
function weeklyBlocks(row) {
  const hits = [];
  row.forEach((cell, i) => {
    const t = String(cell || '').trim();
    if (/^total contacts$/i.test(t)) hits.push({ key: 'contacts', i });
    else if (/^ad spend$/i.test(t)) hits.push({ key: 'spend', i });
    else if (/^signed lead$/i.test(t)) hits.push({ key: 'signed', i });
    else if (/^signed referrals$/i.test(t)) hits.push({ key: 'referrals', i });
  });
  if (!hits.some((h) => h.key === 'contacts')) return null;
  const groups = [];
  let cur = null;
  for (const h of hits) {
    if (!cur || cur.some((x) => x.key === h.key)) { cur = []; groups.push(cur); }
    cur.push(h);
  }
  return groups.map((g, idx) => {
    const cols = {};
    for (const h of g) cols[h.key] = h.i;
    return { program: idx === 0 ? 'agency' : 'ppl', cols, labelCol: (cols.contacts || 1) - 1 };
  });
}
function parseWeekly(csv) {
  const weeks = [];
  let blocks = [];
  for (const row of parseCSVRows(csv)) {
    const next = weeklyBlocks(row);
    if (next) { blocks = next; continue; }
    for (const block of blocks) {
      if (block.cols.contacts == null || block.cols.spend == null || block.cols.signed == null) continue;
      const label = row[block.labelCol];
      const span = parseWeekLabel(label);
      if (!span) continue;
      weeks.push({
        program: block.program, label: String(label).trim(), ...span,
        contacts: num(row[block.cols.contacts]),
        spend: num(row[block.cols.spend]),
        signed: num(row[block.cols.signed]),
        referrals: num(row[block.cols.referrals]),
      });
    }
  }
  return weeks;
}

// UTM tags are a campaign ID for Google, and either the campaign name or ID for Meta. Resolve
// to the campaign's name; anything else non-empty keeps its own label, empty is unattributed.
function campaignResolver() {
  const names = new Map(); // lower-cased name -> name
  const ids = new Map(); // id -> name
  for (const r of [...cache.googleCampaignDaily, ...cache.metaCampaignDaily]) {
    names.set(r.campaign.toLowerCase(), r.campaign);
    if (r.campaignId) ids.set(r.campaignId, r.campaign);
  }
  return (utm) => (!utm ? '' : names.get(utm.toLowerCase()) || ids.get(utm) || utm);
}

// Tab names change rarely. The public /htmlview page was fetched on every poll and was one of
// the calls Google throttled. Hold a good copy for an hour. OAuth metadata fills the same cache
// when the Sheets credential is configured, so htmlview is only the fallback.
const TRACKER_TITLES_TTL_MS = 60 * 60 * 1000;
const TRACKER_WARN_AFTER_FAILURES = 3;
const TRACKER_STALE_MS = 30 * 60 * 1000;
let trackerTitlesCache = null; // { at, titles: Map<gid, title> }
let sheetMetaCache = null; // { at, titles }
const trackerRangeCache = new Map(); // gid -> A1 sheet range
const trackerHealth = new Map(); // gid -> { fails, lastGoodAt, lastGoodRows }

function oauthConfigured() {
  return !!(process.env.OAUTH_CLIENT_ID && process.env.OAUTH_CLIENT_SECRET && process.env.OAUTH_REFRESH_TOKEN);
}
function quoteSheetTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}
async function sheetTitlesByGid() {
  if (sheetMetaCache && Date.now() - sheetMetaCache.at < TRACKER_TITLES_TTL_MS) return sheetMetaCache.titles;
  const meta = await waGetJson(`https://sheets.googleapis.com/v4/spreadsheets/${LEADS_B_DOC_ID}?fields=${encodeURIComponent('sheets.properties')}`);
  const titles = new Map();
  for (const sheet of meta.sheets || []) {
    const props = (sheet || {}).properties || {};
    if (props.sheetId == null || !props.title) continue;
    titles.set(String(props.sheetId), String(props.title));
  }
  if (!titles.size) throw new Error('workbook metadata had no tabs');
  sheetMetaCache = { at: Date.now(), titles };
  return titles;
}
async function trackerRange(tab) {
  const cached = trackerRangeCache.get(tab.gid);
  if (cached) return cached;
  const titles = await sheetTitlesByGid();
  const title = titles.get(String(tab.gid)) || tab.title;
  // The sheet name alone is the whole used grid, the same columns the public CSV export returns.
  const range = quoteSheetTitle(title);
  trackerRangeCache.set(tab.gid, range);
  return range;
}
async function fetchTrackerViaOAuth(tab) {
  const read = async () => {
    const range = await trackerRange(tab);
    const json = await waGetJson(`https://sheets.googleapis.com/v4/spreadsheets/${LEADS_B_DOC_ID}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`);
    return sheetValuesToRows(json.values || []).map((r) => ({ ...r, _tracker: tab.title }));
  };
  try {
    return await read();
  } catch (err) {
    if (!/unable to parse range|not found/i.test(String(err && err.message))) throw err;
    trackerRangeCache.delete(tab.gid);
    sheetMetaCache = null;
    return read();
  }
}
async function fetchTrackerRows(tab) {
  if (oauthConfigured()) {
    try { return await fetchTrackerViaOAuth(tab); }
    catch (err) {
      console.warn(`[${new Date().toISOString()}] ${tab.title} OAuth read failed (${err.message}) — trying the public CSV`);
    }
  }
  const text = await fetchText(csvUrl(tab.gid, LEADS_B_DOC_ID));
  if (text && /^\uFEFF?\s*</.test(text)) throw new Error('the response was not a CSV');
  return parseCSV(text || '').map((r) => ({ ...r, _tracker: tab.title }));
}
async function leadTrackerTitles() {
  if (trackerTitlesCache && Date.now() - trackerTitlesCache.at < TRACKER_TITLES_TTL_MS) return trackerTitlesCache.titles;
  if (oauthConfigured()) {
    try {
      const titles = await sheetTitlesByGid();
      trackerTitlesCache = { at: Date.now(), titles };
      return titles;
    } catch (err) {
      console.warn(`[${new Date().toISOString()}] Lead Tracker tab names via OAuth failed (${err.message}) — trying the public htmlview`);
    }
  }
  try {
    const html = await fetchText('https://docs.google.com/spreadsheets/d/' + LEADS_B_DOC_ID + '/htmlview');
    const titles = new Map();
    const re = /items\.push\(\{name: "([^"]+)", pageUrl:[^}]*gid=(\d+)/g;
    let m;
    while ((m = re.exec(html))) titles.set(m[2], m[1]);
    if (!titles.size) throw new Error('no tab names in the workbook page');
    trackerTitlesCache = { at: Date.now(), titles };
    return titles;
  } catch (err) {
    if (trackerTitlesCache) {
      console.warn(`[${new Date().toISOString()}] Lead Tracker tab names could not be checked (${err.message}) — using cached names`);
      return trackerTitlesCache.titles;
    }
    throw err;
  }
}
// Hard problems mean this poll's rows cannot replace the last good copy. A renamed tab still
// has its data, so that stays a note rather than a failed read.
function trackerReadIssues(tab, rows, titles) {
  const hard = [];
  const soft = [];
  const headers = rows[0] ? Object.keys(rows[0]) : [];
  const missing = TRACKER_HEADERS.filter((h) => !headers.includes(h));
  if (!rows.length) hard.push(`${tab.title} came back empty`);
  else if (rows.length < tab.minRows) hard.push(`${tab.title} has only ${rows.length} rows`);
  if (missing.length) hard.push(`${tab.title} is missing ${missing.join(', ')}`);
  if (titles && titles.size) {
    const title = titles.get(String(tab.gid));
    if (title && title !== tab.title) soft.push(`${tab.title} (gid ${tab.gid}) is named "${title}"`);
    else if (!title && titles.size >= LEAD_TRACKERS.length) soft.push(`${tab.title} (gid ${tab.gid}) is not in the workbook`);
  }
  return { hard, soft };
}
function failureMessage(tab, reason) {
  const text = String(reason || 'unknown error').trim();
  if (text.startsWith(tab.title)) return text;
  return `${tab.title} could not be read (${text})`;
}
// A single throttled poll must not raise the red banner. Warn after 3 failed polls in a row,
// or as soon as the last good copy is more than 30 minutes old (including when there is none).
function noteTrackerAttempt(health, outcome, now) {
  const prev = health || { fails: 0, lastGoodAt: 0 };
  const next = { fails: prev.fails || 0, lastGoodAt: prev.lastGoodAt || 0 };
  if (outcome.ok) {
    next.fails = 0;
    next.lastGoodAt = now;
    return { health: next, failed: false, warn: false };
  }
  next.fails += 1;
  const age = next.lastGoodAt ? now - next.lastGoodAt : Infinity;
  const warn = next.fails >= TRACKER_WARN_AFTER_FAILURES || age > TRACKER_STALE_MS;
  return { health: next, failed: true, warn };
}
function applyTrackerResult(health, tab, outcome, now) {
  const noted = noteTrackerAttempt(health, { ok: !!outcome.ok }, now);
  const next = {
    fails: noted.health.fails,
    lastGoodAt: noted.health.lastGoodAt,
    lastGoodRows: (health && health.lastGoodRows) || null,
  };
  if (!noted.failed) {
    next.lastGoodRows = outcome.rows || [];
    return { health: next, rows: next.lastGoodRows, warnings: outcome.soft || [], incomplete: false, failed: false, warn: false };
  }
  const rows = next.lastGoodRows || [];
  const warnings = noted.warn ? [failureMessage(tab, outcome.reason)] : [];
  return { health: next, rows, warnings, incomplete: rows.length === 0, failed: true, warn: noted.warn };
}
function trackerStatusEntry(tab, health, warnings) {
  const warned = (warnings || []).some((w) => String(w).indexOf(tab.title) !== -1);
  return {
    title: tab.title,
    ok: !warned,
    consecutiveFailures: (health && health.fails) || 0,
    lastGoodAt: (health && health.lastGoodAt) || null,
  };
}
async function fetchLeadTrackers() {
  let titles = null;
  try { titles = await leadTrackerTitles(); }
  catch (err) {
    console.error(`[${new Date().toISOString()}] Lead Tracker tab names could not be checked (${err.message})`);
  }
  const groups = [];
  const warnings = [];
  const status = [];
  const now = Date.now();
  for (const tab of LEAD_TRACKERS) {
    let outcome;
    try {
      const rows = await fetchTrackerRows(tab);
      const issues = trackerReadIssues(tab, rows, titles);
      outcome = issues.hard.length
        ? { ok: false, reason: issues.hard.join('; ') }
        : { ok: true, rows, soft: issues.soft };
    } catch (err) {
      outcome = { ok: false, reason: err.message };
    }
    const applied = applyTrackerResult(trackerHealth.get(tab.gid), tab, outcome, now);
    trackerHealth.set(tab.gid, applied.health);
    groups.push({ rows: applied.rows, incomplete: applied.incomplete });
    warnings.push(...applied.warnings);
    status.push(trackerStatusEntry(tab, applied.health, applied.warnings));
    if (applied.failed) {
      const msg = failureMessage(tab, outcome.reason);
      console.error(`[${new Date().toISOString()}] ${msg} — ${applied.warn ? 'showing the dashboard warning' : 'keeping last known-good, warning suppressed'} (${applied.health.fails} in a row)`);
    } else {
      for (const msg of applied.warnings) console.error(msg);
    }
  }
  return { rows: groups.flatMap((g) => g.rows), warnings, status, incomplete: groups.some((g) => g.incomplete) };
}
function recordTrackerAbort(err) {
  const warnings = [];
  const status = [];
  const now = Date.now();
  const reason = err && err.message ? err.message : 'poll aborted';
  for (const tab of LEAD_TRACKERS) {
    const applied = applyTrackerResult(trackerHealth.get(tab.gid), tab, { ok: false, reason }, now);
    trackerHealth.set(tab.gid, applied.health);
    warnings.push(...applied.warnings);
    status.push(trackerStatusEntry(tab, applied.health, applied.warnings));
  }
  cache.trackerWarnings = warnings;
  cache.trackerStatus = status;
}
async function pollAll() {
  const settled = await Promise.allSettled([
    Promise.all(INTAKE_TABS.map((t) => fetchText(csvUrl(t.gid, INTAKE_DOC_ID)))),
    fetchLeadTrackers(),
    fetchText(csvUrl(WEEKLY_GID, LEADS_B_DOC_ID)),
    fetchText(csvUrl(ALL_LEADS_GID, WORKBOOK_ID)),
    fetchText(csvUrl(SASOONESS_TAB_GID, WORKBOOK_ID)),
    fetchText(csvUrl(ALL_CASES_GID, WORKBOOK_ID)),
    fetchText('https://docs.google.com/spreadsheets/d/' + WALKER_DOC_ID + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(WALKER_LOG_TAB)),
    Promise.all(WALKER_STATE_TABS.map((tab) => fetchText('https://docs.google.com/spreadsheets/d/' + WALKER_DOC_ID + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(tab)))),
    metaDailyFor(CAMPAIGN_PATTERN),
    metaCampaignDailyFor(CAMPAIGN_PATTERN),
    metaAdCampaignsFor(CAMPAIGN_PATTERN),
  ]);
  const names = ['intake tabs', 'lead trackers', '2026 weekly', 'all leads', 'sasooness tab', 'signed cases', 'walker log', 'walker state tabs', 'meta daily', 'meta campaigns', 'meta ads'];
  const failed = settled.map((r, i) => (r.status === 'rejected' ? names[i] + ': ' + ((r.reason && r.reason.message) || r.reason) : null)).filter(Boolean);
  if (failed.length) console.error(`[${new Date().toISOString()}] Sasooness poll kept last known-good for: ${failed.join('; ')}`);
  const [intakeRes, trackerRes, weeklyRes, allLeadsRes, tabRes, casesRes, walkerRes, walkerStateRes, metaDailyRes, metaCampaignRes, metaAdRes] = settled;
  try {
    let intakeSets = null;
    if (intakeRes.status === 'fulfilled') {
      intakeSets = INTAKE_TABS.map((t, i) => ({ channel: t.channel, rows: parseCSV(intakeRes.value[i]) }));
      try {
        const [waRows, extraRows] = await Promise.all([fetchWaLeadRows(), fetchWagencyExtraRows()]);
        cache.wagencyDaily = wagencyDayCounts(waRows, extraRows, intakeSets);
        const applied = applyWaLeadSource(intakeSets, waRows);
        if (!applied.applied) console.warn(`[${new Date().toISOString()}] Sasoones (WA) has no rows on/after ${WA_CUTOFF} — keeping the intake tabs for those days`);
      } catch (err) {
        console.warn(`[${new Date().toISOString()}] Sasoones (WA) read failed (${err.message}) — keeping the intake tabs`);
      }
      try {
        const azRows = await fetchAzLeadRows();
        lastAzLeadRows = azRows;
        const appliedAz = applyAzLeadSource(intakeSets, azRows);
        if (!appliedAz.applied) console.warn(`[${new Date().toISOString()}] Sasoones (AZ) has no rows on/after ${AZ_CUTOFF} — keeping the intake tabs for those days`);
      } catch (err) {
        if (lastAzLeadRows && lastAzLeadRows.length) {
          applyAzLeadSource(intakeSets, lastAzLeadRows);
          console.warn(`[${new Date().toISOString()}] Sasoones (AZ) read failed (${err.message}) — keeping the last Sasoones (AZ) rows`);
        } else {
          console.warn(`[${new Date().toISOString()}] Sasoones (AZ) read failed (${err.message}) — keeping the intake tabs`);
        }
      }
    }
    if (trackerRes.status === 'fulfilled') {
      const trackers = trackerRes.value;
      cache.trackerWarnings = trackers.warnings;
      cache.trackerStatus = trackers.status;
      const rowsB = trackers.rows;
      const intakeOk = !!(intakeSets && intakeSets[0] && intakeSets[0].rows.length >= 10);
      const rowsOk = rowsB.length >= 10;
      // A finished tracker read still refreshes the client sheet when intake failed.
      // A tracker with no last-good rows does not replace a lead list we already have.
      if (!trackers.incomplete && rowsOk) cache.trackerRows = rowsB;
      if (!intakeOk || !rowsOk || (trackers.incomplete && cache.leads.length)) {
        console.error(`[${new Date().toISOString()}] Sasooness lead trackers look broken (OG=${intakeSets ? intakeSets[0].rows.length : 'n/a'}, CRM=${rowsB.length} rows)${trackers.warnings.length ? ': ' + trackers.warnings.join('; ') : ''} — keeping last known-good leads`);
      } else {
        cache.leads = mergeLeads(intakeSets, rowsB);
        cache.trackerRows = rowsB;
      }
    } else {
      recordTrackerAbort(trackerRes.reason);
    }
    if (weeklyRes.status === 'fulfilled') {
      const weekly = parseWeekly(weeklyRes.value);
      if (weekly.length >= 10) cache.weekly = weekly; else console.warn(`[${new Date().toISOString()}] Sasooness 2026 weekly tab looks broken (${weekly.length} weeks) — keeping last known-good`);
    }
    if (allLeadsRes.status === 'fulfilled') {
      const campaignTags = parseCampaignTags(allLeadsRes.value);
      if (campaignTags.byEmail.size >= 30) cache.campaignTags = campaignTags;
    }
    if (tabRes.status === 'fulfilled') {
      const schedule = parseSchedule(tabRes.value);
      if (schedule.length >= 3) cache.schedule = schedule; else console.warn(`[${new Date().toISOString()}] Sasooness fee/budget schedule not found (${schedule.length} months) — keeping last known-good`);
    }
    if (casesRes.status === 'fulfilled') {
      const casesCsv = casesRes.value;
      if (String(casesCsv || '').trimStart().startsWith('<')) console.warn(`[${new Date().toISOString()}] Sasooness signed-cases tab not readable — keeping last known-good dropped list`);
      else cache.droppedEmails = parseDropped(casesCsv);
    }
    // Union the rollup with the per-state tabs, deduped on (person, date, campaign, ad) — a lead
    // present in both isn't double-counted, but one only in a state tab (dropped by the rollup)
    // still gets in.
    // The rollup logs every form submission with that submission's own ad. The per-state tabs
    // ("Sasoones WA"/"AZ") only list deliveries, and for a person who submitted more than once they
    // repeat the ad from the first time — so for the same person on the same day the rollup's row
    // is the one kept, and a state-tab row only fills in a delivery the rollup doesn't have at all
    // (marked `backup`, so it also loses any tie). Without this, Joseph Humiston's 11/6 lead showed
    // NR3RonHook from the WA tab while Walker logged that submission under GirlHurtHook, and the
    // duplicate rows were counted twice in the campaign's daily lead total.
    if (walkerRes.status === 'fulfilled' && walkerStateRes.status === 'fulfilled') {
      const walkerCsv = walkerRes.value;
      const walkerStateCsvs = walkerStateRes.value;
      const walkerLogRollup = parseWalkerLog(walkerCsv);
      const walkerLogStates = walkerStateCsvs.flatMap((csv) => parseWalkerLog(csv));
      const rollupDays = new Set();
      for (const r of walkerLogRollup) { if (r.email) rollupDays.add(r.date + '|e' + r.email); if (r.phone) rollupDays.add(r.date + '|p' + r.phone); }
      const seenWalkerRows = new Set();
      const walkerLog = [];
      for (const r of walkerLogRollup) {
        const key = [r.email, r.phone, r.date, r.campaignId, r.adId].join('|');
        if (seenWalkerRows.has(key)) continue;
        seenWalkerRows.add(key);
        walkerLog.push(r);
      }
      for (const r of walkerLogStates) {
        if ((r.email && rollupDays.has(r.date + '|e' + r.email)) || (r.phone && rollupDays.has(r.date + '|p' + r.phone))) continue;
        const key = [r.email, r.phone, r.date].join('|');
        if (seenWalkerRows.has(key)) continue;
        seenWalkerRows.add(key);
        walkerLog.push({ ...r, backup: true });
      }
      if (walkerLog.length >= 100) cache.walkerLog = walkerLog; else console.warn(`[${new Date().toISOString()}] Walker lead log looks broken (${walkerLog.length} rows) — keeping last known-good`);
    }
    if (metaDailyRes.status === 'fulfilled') cache.metaDaily = metaDailyRes.value;
    if (metaCampaignRes.status === 'fulfilled') cache.metaCampaignDaily = metaCampaignRes.value;
    if (metaAdRes.status === 'fulfilled') cache.metaAdCampaigns = metaAdRes.value;
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = err.message;
    console.error('Sasooness poll error:', err.message);
  }
}

function getData() {
  const campaignSpend = [
    ...cache.googleCampaignDaily.map((r) => ({ campaign: r.campaign, platform: 'Google', date: r.date, spend: r.spend })),
    ...cache.metaCampaignDaily.map((r) => ({ campaign: r.campaign, platform: 'Meta', date: r.date, spend: r.spend })),
  ];
  const resolve = campaignResolver();
  const tagsFor = (l) => {
    for (const e of l.emails || [l.email]) { const t = cache.campaignTags.byEmail.get(e); if (t && t.utm) return t; }
    for (const e of l.emails || [l.email]) { const t = cache.campaignTags.byEmail.get(e); if (t) return t; }
    return cache.campaignTags.byPhone.get(phone10(l.phone)) || null;
  };
  // An OG lead's ad: Google tags carry the ad ID (resolved to its name); Meta tags carry the ad name.
  const ogOrigin = (tags, campaign) => ({
    contactSource: tags ? tags.source : '',
    campaignId: '',
    campaignName: campaign,
    adId: tags && /^\d{6,}$/.test(tags.term) ? tags.term : '',
    adName: tags ? (/^\d{6,}$/.test(tags.term) ? cache.adNames.get(tags.term) || '' : tags.term) : '',
  });
  // A signed case that later dropped is no longer a case, so it reads as Dropped everywhere.
  const wByEmail = new Map(), wByPhone = new Map();
  for (const w of cache.walkerLog) {
    if (w.email) (wByEmail.get(w.email) || wByEmail.set(w.email, []).get(w.email)).push(w);
    if (w.phone) (wByPhone.get(w.phone) || wByPhone.set(w.phone, []).get(w.phone)).push(w);
  }
  const leads = cache.leads.map(({ emails, ...l }) => {
    // Off: Lead Tracker's Status is the source of truth for signed cases (user, 2026-11-04), so a
    // lead it says is "Signed Up" stays signed even when ALL CLIENT CASES marks it dropped.
    const dropped = false && isSigned(l) && (emails || [l.email]).some((e) => cache.droppedEmails.has(e));
    const partner = l.channel === 'Lead Prosper AZ' || l.channel === 'Lead Prosper WA';
    const tags = tagsFor({ emails, email: l.email, phone: l.phone });
    // The ALL LEADS tab sometimes records the ad but leaves UTM Campaign blank for that row —
    // recover the campaign from the ad itself rather than leaving it unattributed. A Google ad's
    // UTM Term is a numeric ID (cache.adCampaign, keyed by that ID); a Meta ad's UTM Term is
    // literally the ad's name instead, and that same creative commonly runs under several
    // different clients' campaigns — so a name lookup is scoped to Sasooness's own campaigns
    // (metaAdCampaignsFor(CAMPAIGN_PATTERN) already filtered that) and picks whichever of those
    // campaigns ran closest to the lead's own date, rather than just the first match.
    const term = tags ? tags.term : '';
    const adId = /^\d{6,}$/.test(term) ? term : '';
    let campaign = resolve(tags ? tags.utm : '') || (adId ? cache.adCampaign.get(adId) || '' : '');
    if (!campaign && !adId && term) {
      const candidates = cache.metaAdCampaigns.get(term);
      if (candidates && candidates.length) {
        const leadDate = l.createdDate;
        const best = candidates.reduce((a, b) => (Math.abs(new Date(b.date) - new Date(leadDate)) < Math.abs(new Date(a.date) - new Date(leadDate)) ? b : a));
        campaign = best.campaign;
      }
    }
    return {
      ...l, status: dropped ? 'Dropped' : l.status, campaign,
      // programOfSigned() in the dashboard reads these. They ride along on `l` from the CRM row;
      // named here so a later edit doesn't drop them from the payload.
      marketingSource: l.marketingSource || '',
      state: l.state || '',
      caseLocation: l.caseLocation || '',
      origin: partner ? walkerOrigin({ emails, email: l.email, phone: l.phone, createdDate: l.createdDate }, wByEmail, wByPhone) : ogOrigin(tags, campaign),
    };
  });

  // For the deduction table: for every Walker campaign an Agency/PPL lead came from, that
  // campaign's daily spend and daily lead counts (all leads, and qualified ones) from Walker's log.
  const usedCampaigns = new Set(leads.filter((l) => l.origin && l.origin.campaignId).map((l) => l.origin.campaignId));
  const leadsByDay = new Map();
  for (const w of cache.walkerLog) {
    if (!usedCampaigns.has(w.campaignId)) continue;
    const key = w.campaignId + '|' + w.date;
    const cur = leadsByDay.get(key) || { campaignId: w.campaignId, date: w.date, leads: 0, qualified: 0 };
    cur.leads++;
    if (/^qualified$/i.test(w.status)) cur.qualified++;
    leadsByDay.set(key, cur);
  }
  const walker = {
    campaigns: [...usedCampaigns].map((id) => ({ campaignId: id, name: cache.campaignNames.get(id) || id })),
    spendDaily: cache.agencySpend.filter((r) => usedCampaigns.has(r.campaignId)),
    leadsDaily: [...leadsByDay.values()],
  };
  return {
    leads, googleDaily: cache.googleDaily, metaDaily: cache.metaDaily,
    campaignSpend, walker, wagencyDaily: cache.wagencyDaily || [], settings: { schedule: cache.schedule, warnings: cache.trackerWarnings || [], trackerStatus: cache.trackerStatus || [] }, updatedAt: cache.updatedAt, lastError: cache.lastError,
  };
}

// What the client's own dashboard is built from: the 2026 tab's weekly numbers and the Lead
// Tracker tab's rows as-is (no merging with the intake tabs or the internal campaign data).
function getClientSheet() {
  return { weeks: cache.weekly, trackerRows: cache.trackerRows, updatedAt: cache.updatedAt };
}

module.exports = { pollAll: require('./poll-schedule').singleFlight(pollAll), updateGoogleSpend, getData, getClientSheet, parseSchedule, applyWaLeadSource, applyAzLeadSource, mergeLeads, wagencyDayCounts, sheetValuesToRows, applyTrackerResult, WA_CUTOFF, WA_LEADS_TAB, AZ_CUTOFF, AZ_LEADS_TAB, AZ_LEADS_GID, AZ_RULES_FROM, AZ_REPEAT_DAYS };
