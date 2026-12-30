// KM Law Firm PLLC — signed cases before SIGNED_CUTOFF come from the "Getloud Active Client"
// workbook's ALL CLIENT CASES tab (KM's own block). Each converted intake is its own case.
// Signed cases on and after SIGNED_CUTOFF come from the n8n tab of the STUDIO AUTOMATED
// workbook, counted once per name + conversion date. Leads before CUTOFF come from that
// workbook's ALL LEADS tab (Sub account "km law", one row per person). Leads on and after
// CUTOFF come from the "KM Law (PA)" tab of a separate workbook, one row per person. Ad spend
// is the KM Law Meta campaign (shared Meta export) plus the Google campaign that includes KM,
// filtered out of the main tracker's already-fetched spend. The fee and ad budget still come
// from the KM Law tab.
const https = require('https');
const { csvUrl, fetchText, parseCSVRows, parseCSV, num, toISODate, phone10 } = require('./csv-utils');
const { metaDailyFor } = require('./meta-spend');

const WORKBOOK_ID = '1rYN9P0oVlEwlxpk53ZqDDGIcZ9154bm-k709KUMIT_A';
const ALL_LEADS_GID = '1706081278';
const ALL_CASES_GID = '722868032';
const ALL_CASES_TAB = 'ALL CLIENT CASES';
// KM Law tab: holds the per-lead marketing fee ("$/Lead") and the monthly "AD Budget".
const KM_TAB_GID = '0';
// STUDIO AUTOMATED, tab "KM LAW Automated Signed Cases  n8n" (two spaces before n8n).
// Conversion date is column B. The sheet is private, so a failed public CSV export
// falls back to the dashboard OAuth credential.
const N8N_DOC_ID = '1hFoTqbXqnwcpk3vWnSqgkswe-ayAQXqFhiEGVy0C9qo';
const N8N_GID = '1887124974';
const N8N_TAB = 'KM LAW Automated Signed Cases  n8n';
const SIGNED_CUTOFF = '2026-12-01';
// "Walker PPL Leads - loudrnwcpa", tab "KM Law (PA)". Not a public sheet (CSV export is 401),
// so pollAll reads it with the dashboard OAuth credential. The whole tab is KM Law.
const NEW_LEADS_DOC_ID = '1yu4UlX3wwe11NZvDO1RZ2S5vFMAcGHTOISRNVULq1l0';
const NEW_LEADS_TAB = 'KM Law (PA)';
const NEW_LEADS_GID = '322714212';
const CUTOFF = '2026-10-06';
// Returning leads count again only from this day. Earlier new-tab returns stay
// deduped against the pre-cutoff ALL LEADS person, so Oct/Nov counts do not move.
const RETURNING_FROM = '2026-12-01';

const CAMPAIGN_PATTERN = /\bKM\b/i;
const math = require('./shared/client-math');
const PA_CAMPAIGN_ID = math.PA_SHARED_CAMPAIGN_ID;
const PA_CAMPAIGN_NAME = math.PA_SHARED_CAMPAIGN_NAME;

let cache = { cases: [], leadsDaily: [], googleDaily: [], googleOtherDaily: [], paDaily: [], metaDaily: [], settings: { feePerLead: 35, monthlyAdBudget: 20000 }, updatedAt: null, lastError: null, casesError: null };
let adNames = new Map(); // adId -> ad name, learned from the main tracker's rows

function isPaSharedCampaign(r) {
  return String(r.campaignId || '') === PA_CAMPAIGN_ID || (r.campaignName || '') === PA_CAMPAIGN_NAME;
}

function updateGoogleSpend(rows) {
  const other = new Map();
  const pa = new Map();
  for (const r of rows) {
    if (r.adId && r.adName) adNames.set(String(r.adId), r.adName);
    if (r.platform !== 'GOOGLE') continue;
    if (isPaSharedCampaign(r)) {
      pa.set(r.date, (pa.get(r.date) || 0) + r.spend);
      continue;
    }
    if (!CAMPAIGN_PATTERN.test(r.campaignName || '')) continue;
    other.set(r.date, (other.get(r.date) || 0) + r.spend);
  }
  cache.googleOtherDaily = [...other.entries()].map(([date, spend]) => ({ date, spend: Math.round(spend * 100) / 100 }));
  cache.paDaily = [...pa.entries()].map(([date, spend]) => ({ date, spend: Math.round(spend * 100) / 100, campaignId: PA_CAMPAIGN_ID }));
  cache.googleDaily = mergeGoogleDaily(cache.googleOtherDaily, cache.paDaily);
  cache.updatedAt = Date.now();
}

function jfineLeadsByDate() {
  try { return require('./jfine').getLeadsByDate(); }
  catch (err) { return new Map(); }
}

function overflowLeadsByDate() {
  try { return require('./pa-overflow').getLeadsByDate(); }
  catch (err) { return new Map(); }
}

// CPL that day is PA spend ÷ (KM + J Fine real leads + PA overflow). KM keeps
// CPL × KM leads. A day with no J Fine leads and no overflow stays 100% KM.
function splitGoogleDaily() {
  const paShare = math.paSharedSpend(cache.paDaily, cache.leadsDaily, jfineLeadsByDate(), 'km', overflowLeadsByDate());
  return mergeGoogleDaily(cache.googleOtherDaily, paShare);
}

function mergeGoogleDaily(otherDaily, paDaily) {
  const byDate = new Map();
  for (const r of otherDaily || []) byDate.set(r.date, (byDate.get(r.date) || 0) + (r.spend || 0));
  for (const r of paDaily || []) byDate.set(r.date, (byDate.get(r.date) || 0) + (r.spend || 0));
  return [...byDate.entries()].map(([date, spend]) => ({ date, spend: Math.round(spend * 100) / 100 })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// KM's block is the first eight columns of ALL CLIENT CASES (other clients sit to the right
// and are not read here). Each converted intake is its own signed case, so a second row for
// the same person counts again. A row the sheet worker moved out is blank in A–D; campaign,
// ad set, and ad formulas in E–G can still show a value and must not create a case.
// The AD column holds either an ad ID or a plain ad name; IDs are resolved to names when known.
function cleanCell(v) {
  return String(v || '').replace(/[\u200b\ufeff]/g, '').trim();
}
function normCaseName(v) {
  return cleanCell(v).toLowerCase().replace(/\s+/g, ' ');
}
function valuesToCsv(values) {
  return (values || []).map((row) => (row || []).map((cell) => {
    const s = String(cell == null ? '' : cell);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',')).join('\n');
}

function parseCases(csv) {
  const cases = [];
  for (const r of parseCSVRows(csv).slice(2)) {
    const cells = r.map(cleanCell);
    const [intake, conversion, name, email, , , ad] = cells;
    if (![intake, conversion, name, email].some(Boolean)) continue;
    const conversionDate = toISODate(conversion);
    if (!conversionDate || !name) continue;
    cases.push({ name, email: email.toLowerCase(), intakeDate: toISODate(intake), conversionDate, ad });
  }
  return cases;
}

// n8n tab: one header row. Conversion date is column B, name is column C.
// Duplicate name + conversion date rows count once. Rows before `since` are dropped
// when since is set; combineSignedCases uses SIGNED_CUTOFF for that.
function parseN8nCaseRows(rows, opts) {
  const since = opts && opts.since;
  const cases = [];
  const seen = new Set();
  const list = rows || [];
  let start = 0;
  if (list.length) {
    const first = (list[0] || []).map(cleanCell);
    const head = (first[0] + ' ' + first[1]).toLowerCase();
    if (head.includes('intake') || head.includes('conversion')) start = 1;
  }
  for (const r of list.slice(start)) {
    const cells = (r || []).map(cleanCell);
    const conversionDate = toISODate(cells[1]);
    const name = cells[2] || '';
    if (!conversionDate || !name) continue;
    if (since && conversionDate < since) continue;
    const key = normCaseName(name) + '|' + conversionDate;
    if (seen.has(key)) continue;
    seen.add(key);
    cases.push({
      name,
      email: (cells[3] || '').toLowerCase(),
      intakeDate: toISODate(cells[0]),
      conversionDate,
      ad: cells[6] || '',
    });
  }
  return cases;
}
function parseN8nCases(csv, opts) {
  return parseN8nCaseRows(parseCSVRows(csv), opts);
}

// Pre-cutoff history stays on ALL CLIENT CASES so November and all-time counts
// do not move. From SIGNED_CUTOFF, only the n8n tab counts.
function combineSignedCases(historyCases, n8nCases) {
  const pre = (historyCases || []).filter((c) => c.conversionDate && c.conversionDate < SIGNED_CUTOFF);
  const post = (n8nCases || []).filter((c) => c.conversionDate && c.conversionDate >= SIGNED_CUTOFF);
  return pre.concat(post);
}

// Each figure sits directly under its label cell ("$/Lead" -> 35, "AD Budget" -> 20000), so find the
// label wherever it is rather than hard-coding a cell address that breaks when rows move.
function parseSettings(csv) {
  const rows = parseCSVRows(csv);
  const below = (label) => {
    for (let r = 0; r < rows.length - 1; r++) {
      const c = rows[r].findIndex((v) => (v || '').trim().toLowerCase() === label);
      if (c !== -1) { const n = num(rows[r + 1][c]); if (n > 0) return n; }
    }
    return null;
  };
  return { feePerLead: below('$/lead'), monthlyAdBudget: below('ad budget') };
}

function normLeadEmail(v) { return String(v || '').trim().toLowerCase(); }
function normLeadName(v) { return String(v || '').trim().toLowerCase().replace(/\s+/g, ' '); }
function dailyFromPeople(people) {
  const byDate = new Map();
  for (const p of people) byDate.set(p.date, (byDate.get(p.date) || 0) + 1);
  return [...byDate.entries()].map(([date, leads]) => ({ date, leads })).sort((a, b) => (a.date < b.date ? -1 : 1));
}
// One lead per person (earliest date), matching on email OR phone since the same person is often
// entered twice under different emails. A row with neither is matched on name. Reduced to per-day
// counts so no contact details reach the browser. Only dates before CUTOFF are kept from this
// series; on/after CUTOFF, the KM Law (PA) tab supplies the people, deduped the same way.
// A person who already appears before the cutoff and returns on the new tab is counted
// again on the later date.
function peopleFromAllLeads(csv) {
  const people = [];
  const byEmail = new Map();
  const byPhone = new Map();
  const byName = new Map();
  for (const r of parseCSV(csv)) {
    if ((r['Sub account'] || '').trim().toLowerCase() !== 'km law') continue;
    const date = toISODate(r['Date']);
    const email = normLeadEmail(r['Email']);
    const phone = phone10(r['Phone']);
    const name = normLeadName(r['Name']);
    // Same key as before: a row with no email, phone, or GHL id is not a lead. Name is kept
    // on the person so a later KM Law (PA) row with no email or phone can still match them.
    const key = email || phone || String(r['GHL Contact ID'] || '').trim() || '';
    if (!date || !key) continue;
    const existing = (email && byEmail.get(email)) || (phone && byPhone.get(phone)) || null;
    const person = existing || { date, email, phone, name };
    if (!existing) people.push(person);
    else if (date < person.date) person.date = date;
    if (email) byEmail.set(email, person);
    if (phone) byPhone.set(phone, person);
    if (!email && !phone && name) byName.set(name, person);
  }
  return people;
}
function parseLeadsDaily(csv) {
  return dailyFromPeople(peopleFromAllLeads(csv));
}

// Reads use the dashboard's read-only Sheets credential (OAUTH_CLIENT_ID/SECRET/REFRESH_TOKEN),
// same token exchange as overview.js. Private workbooks fall back to this after CSV export fails.
function oauthConfigured() {
  return !!(process.env.OAUTH_CLIENT_ID && process.env.OAUTH_CLIENT_SECRET && process.env.OAUTH_REFRESH_TOKEN);
}
let token = null, tokenExpiry = 0;
function getAccessToken() {
  if (token && Date.now() < tokenExpiry - 60000) return Promise.resolve(token);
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
          token = json.access_token; tokenExpiry = Date.now() + (json.expires_in || 3600) * 1000;
          resolve(token);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('token request timed out')));
    req.end(body);
  });
}

function getJson(url) {
  return getAccessToken().then((t) => new Promise((resolve, reject) => {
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

// Sheet title is resolved from NEW_LEADS_GID once, then remembered. NEW_LEADS_TAB is the fallback
// if the gid isn't in the workbook metadata.
let cachedNewLeadsRange = '';
function fetchNewLeadsValues() {
  const rangeReady = cachedNewLeadsRange
    ? Promise.resolve(cachedNewLeadsRange)
    : getJson(`https://sheets.googleapis.com/v4/spreadsheets/${NEW_LEADS_DOC_ID}?fields=${encodeURIComponent('sheets.properties')}`).then((meta) => {
      const found = (meta.sheets || []).find((s) => String(((s || {}).properties || {}).sheetId) === NEW_LEADS_GID);
      const title = (found && found.properties && found.properties.title) || NEW_LEADS_TAB;
      cachedNewLeadsRange = `'${String(title).replace(/'/g, "''")}'!A:S`;
      return cachedNewLeadsRange;
    });
  return rangeReady.then((range) => getJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${NEW_LEADS_DOC_ID}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`
  ).then((j) => j.values || []));
}

const cachedTabRanges = new Map();
function fetchTabValues(docId, gid, fallbackTitle, cols) {
  const key = docId + ':' + gid;
  const rangeReady = cachedTabRanges.has(key)
    ? Promise.resolve(cachedTabRanges.get(key))
    : getJson(`https://sheets.googleapis.com/v4/spreadsheets/${docId}?fields=${encodeURIComponent('sheets.properties')}`).then((meta) => {
      const found = (meta.sheets || []).find((s) => String(((s || {}).properties || {}).sheetId) === String(gid));
      const title = (found && found.properties && found.properties.title) || fallbackTitle;
      const range = `'${String(title).replace(/'/g, "''")}'!${cols || 'A:H'}`;
      cachedTabRanges.set(key, range);
      return range;
    });
  return rangeReady.then((range) => getJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${docId}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`
  ).then((j) => j.values || []));
}

function looksLikeCsv(text) {
  return !!(text && !String(text).trimStart().startsWith('<'));
}

// Public CSV first. If that export is 401, HTML, or otherwise unreadable, read the
// same tab over the Sheets API with the production OAuth credential.
async function fetchCsvOrValues(docId, gid, title, cols) {
  let csvErr = null;
  try {
    const csv = await fetchText(csvUrl(gid, docId));
    if (looksLikeCsv(csv)) return { csv, values: parseCSVRows(csv) };
    csvErr = new Error('CSV is not readable');
  } catch (err) {
    csvErr = err;
  }
  if (!oauthConfigured()) throw csvErr;
  console.warn(`[${new Date().toISOString()}] sheet ${gid} CSV failed (${csvErr.message}) — trying Sheets API`);
  const values = await fetchTabValues(docId, gid, title, cols);
  return { csv: valuesToCsv(values), values };
}

async function fetchHistoryCases() {
  const got = await fetchCsvOrValues(WORKBOOK_ID, ALL_CASES_GID, ALL_CASES_TAB, 'A:H');
  return parseCases(got.csv);
}

async function fetchN8nCases() {
  const got = await fetchCsvOrValues(N8N_DOC_ID, N8N_GID, N8N_TAB, 'A:H');
  return parseN8nCaseRows(got.values, { since: SIGNED_CUTOFF });
}

// previous is kept when the n8n tab cannot be read. History prefers a fresh ALL CLIENT
// CASES read, then the last known pre-cutoff cases, so a 401 on the old workbook does
// not blank November.
async function nextSignedCases(previous) {
  let history = null;
  let historyErr = null;
  try { history = await fetchHistoryCases(); }
  catch (err) { historyErr = err; }

  let n8n = null;
  let n8nErr = null;
  try { n8n = await fetchN8nCases(); }
  catch (err) { n8nErr = err; }

  if (!n8n || !n8n.length) {
    return { cases: previous, reason: (n8nErr && n8nErr.message) || 'n8n signed cases empty' };
  }

  let pre = [];
  if (history && history.filter((c) => c.conversionDate < SIGNED_CUTOFF).length >= 20) {
    pre = history;
  } else {
    pre = previous || [];
    if (historyErr) console.warn(`[${new Date().toISOString()}] KM ALL CLIENT CASES history failed (${historyErr.message}) — keeping last known-good pre-${SIGNED_CUTOFF} cases`);
  }
  const combined = combineSignedCases(pre, n8n);
  const preCount = combined.filter((c) => c.conversionDate < SIGNED_CUTOFF).length;
  if (preCount < 20) {
    return { cases: previous && previous.length ? previous : combined, reason: 'pre-' + SIGNED_CUTOFF + ' history looks broken (' + preCount + ')' };
  }
  return { cases: combined, reason: '' };
}

// A blank UTM campaign is common on real KM Law (PA) rows, so that alone is not junk.
// Drop the row only when the campaign is blank AND the name, email, or phone is
// obviously fake (tgugtuy ghyugyu / 262-626-2626). Disqualified stays counted.
function fakeKmPhone(phone) {
  const d = phone10(phone);
  if (!d) return false;
  if (/^(\d)\1{9}$/.test(d)) return true;
  if (/^(\d{2})\1{4}$/.test(d)) return true;
  if (/555(?:01\d{2}|1212)$/.test(d)) return true;
  return false;
}
function fakeKmName(name) {
  const n = normLeadName(name);
  if (!n) return false;
  if (/\b(?:test|asdf|qwerty|fake|junk)\b/.test(n)) return true;
  if (!/[aeiouy]/.test(n)) return true;
  return n.split(/\s+/).some((part) => part.length >= 6 && /(.{2,3})\1/.test(part));
}
function fakeKmEmail(email) {
  const local = String(email || '').split('@')[0] || '';
  if (!local) return false;
  if (/^(?:test|asdf|fake|junk)/.test(local)) return true;
  return local.length >= 6 && /(.{2,3})\1/.test(local);
}
function isJunkKmLead(name, email, phone, utmCampaign) {
  if (String(utmCampaign || '').trim()) return false;
  return fakeKmName(name) || fakeKmEmail(email) || fakeKmPhone(phone);
}

// Date cells look like "2026-10-06 4:03:08"; the day is the first 10 characters, as written.
// Each person counts once: email or phone, otherwise name, and the earliest row is kept.
function peopleFromKmSheet(values) {
  const rows = values || [];
  if (!rows.length) return [];
  const headers = (rows[0] || []).map((h) => String(h || '').trim());
  const col = (name, fallback) => { const i = headers.indexOf(name); return i === -1 ? fallback : i; };
  const dateCol = col('Date', 0);
  const nameCol = col('Name', 1);
  const emailCol = col('Email', 2);
  const phoneCol = col('Phone', 3);
  const utmCol = col('UTM Campaign', 5);
  const people = [];
  const byEmail = new Map();
  const byPhone = new Map();
  const byName = new Map();
  for (const row of rows.slice(1)) {
    const date = String((row && row[dateCol]) || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const email = normLeadEmail(row && row[emailCol]);
    const phone = phone10(row && row[phoneCol]);
    const name = normLeadName(row && row[nameCol]);
    if (!email && !phone && !name) continue;
    if (isJunkKmLead(row && row[nameCol], row && row[emailCol], row && row[phoneCol], row && row[utmCol])) continue;
    const existing = (email && byEmail.get(email)) || (phone && byPhone.get(phone)) || ((!email && !phone && name) ? byName.get(name) : null) || null;
    const person = existing || { date, email, phone, name };
    if (!existing) people.push(person);
    else if (date < person.date) person.date = date;
    if (email) byEmail.set(email, person);
    if (phone) byPhone.set(phone, person);
    if (!email && !phone && name) byName.set(name, person);
  }
  return people;
}
function parseKmLeadsSheet(values) {
  return dailyFromPeople(peopleFromKmSheet(values));
}

// Old deduped people strictly before CUTOFF, new-tab people on and after it. From
// RETURNING_FROM, a match against a pre-cutoff person is a returning lead and counts again
// on the new-tab date. Before that day, the earlier person still suppresses the new-tab row.
// Matches among new-tab rows still collapse to one person, keeping the earliest date.
function combinePeople(oldPeople, newPeople) {
  const people = [];
  const byEmail = new Map();
  const byPhone = new Map();
  const byName = new Map();
  const remember = (person, p) => {
    if (p.email) byEmail.set(p.email, person);
    if (p.phone) byPhone.set(p.phone, person);
    if (p.name) byName.set(p.name, person);
  };
  // The pre-cutoff people are already one per person. Place them as they are, including two
  // people who share a name but not an email or phone.
  for (const p of oldPeople || []) {
    if (!p.date || p.date >= CUTOFF) continue;
    const person = { date: p.date, email: p.email || '', phone: p.phone || '', name: p.name || '' };
    people.push(person);
    remember(person, person);
  }
  for (const p of newPeople || []) {
    if (!p.date || p.date < CUTOFF) continue;
    const existing = (p.email && byEmail.get(p.email)) || (p.phone && byPhone.get(p.phone)) || ((!p.email && !p.phone && p.name) ? byName.get(p.name) : null) || null;
    if (!existing || (existing.date < CUTOFF && p.date >= RETURNING_FROM)) {
      const person = { date: p.date, email: p.email || '', phone: p.phone || '', name: p.name || '' };
      people.push(person);
      remember(person, person);
      remember(person, p);
    } else {
      if (existing.date >= CUTOFF && p.date < existing.date) existing.date = p.date;
      remember(existing, p);
    }
  }
  return people;
}
function combineLeadsDaily(oldDaily, newDaily) {
  const byDate = new Map();
  for (const r of oldDaily || []) if (r.date && r.date < CUTOFF) byDate.set(r.date, r.leads);
  for (const r of newDaily || []) if (r.date && r.date >= CUTOFF) byDate.set(r.date, r.leads);
  return [...byDate.entries()].map(([date, leads]) => ({ date, leads })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// previous is kept when the new tab has nothing on/after the cutoff, when the old export is too
// small to be real (HTML or a broken share — it has to still supply 30 days before the cutoff),
// or when the combined series itself is under 30 days. A thrown fetch never reaches here.
function nextLeadsDaily(previous, leadsCsv, newValues) {
  const newPeople = peopleFromKmSheet(newValues).filter((p) => p.date >= CUTOFF);
  if (!newPeople.length) return { leadsDaily: previous, reason: 'no rows on/after ' + CUTOFF };
  const oldPeople = peopleFromAllLeads(leadsCsv);
  const preCutoffDays = new Set(oldPeople.filter((p) => p.date < CUTOFF).map((p) => p.date)).size;
  const combined = dailyFromPeople(combinePeople(oldPeople, newPeople));
  if (preCutoffDays < 30 || combined.length < 30) {
    return { leadsDaily: previous, reason: 'old ' + preCutoffDays + ' days before cutoff, combined ' + combined.length + ' days' };
  }
  return { leadsDaily: combined, reason: '' };
}

async function pollAll() {
  try {
    const metaDaily = await metaDailyFor(CAMPAIGN_PATTERN);
    cache.metaDaily = metaDaily;

    try {
      const kmTabCsv = await fetchText(csvUrl(KM_TAB_GID, WORKBOOK_ID));
      const settings = parseSettings(kmTabCsv);
      cache.settings = { feePerLead: settings.feePerLead || cache.settings.feePerLead, monthlyAdBudget: settings.monthlyAdBudget || cache.settings.monthlyAdBudget };
    } catch (err) {
      console.warn(`[${new Date().toISOString()}] KM Law tab failed (${err.message}) — keeping last known-good fee and budget`);
    }

    try {
      const leadsCsv = await fetchText(csvUrl(ALL_LEADS_GID, WORKBOOK_ID));
      const next = nextLeadsDaily(cache.leadsDaily, leadsCsv, await fetchNewLeadsValues());
      if (next.reason) {
        cache.newSheetError = next.reason;
        console.warn(`[${new Date().toISOString()}] KM leads look broken (${next.reason}) — keeping last known-good`);
      } else {
        cache.leadsDaily = next.leadsDaily;
        cache.newSheetError = null;
      }
    } catch (err) {
      cache.newSheetError = err.message;
      console.warn(`[${new Date().toISOString()}] KM leads sheet failed (${err.message}) — keeping last known-good leads`);
    }

    // Cases are fetched on their own so a 401 on the old workbook cannot block the n8n tab.
    try {
      const next = await nextSignedCases(cache.cases);
      if (next.reason) {
        cache.casesError = next.reason;
        console.warn(`[${new Date().toISOString()}] KM signed cases look broken (${next.reason}) — keeping last known-good`);
      } else {
        cache.cases = next.cases;
        cache.casesError = null;
      }
    } catch (err) {
      cache.casesError = err.message;
      console.warn(`[${new Date().toISOString()}] KM signed cases failed (${err.message}) — keeping last known-good`);
    }

    if (cache.cases.length) {
      cache.updatedAt = Date.now();
      cache.lastError = cache.casesError && cache.cases.length < 20 ? cache.casesError : null;
    } else {
      cache.lastError = cache.casesError || cache.lastError;
    }
  } catch (err) {
    cache.lastError = err.message;
    console.error('KM poll error:', err.message);
  }
}

function getData() {
  const cases = cache.cases.map((c) => ({ ...c, adName: adNames.get(c.ad) || c.ad }));
  return { cases, leadsDaily: cache.leadsDaily, googleDaily: splitGoogleDaily(), paDaily: cache.paDaily, metaDaily: cache.metaDaily, settings: cache.settings, updatedAt: cache.updatedAt, lastError: cache.lastError, newSheetError: cache.newSheetError || null, casesError: cache.casesError || null };
}

module.exports = {
  pollAll: require('./poll-schedule').singleFlight(pollAll), updateGoogleSpend, getData,
  parseCases, parseN8nCases, parseN8nCaseRows, combineSignedCases, nextSignedCases,
  parseLeadsDaily, parseKmLeadsSheet, peopleFromKmSheet, isJunkKmLead, combinePeople, combineLeadsDaily, nextLeadsDaily, splitGoogleDaily,
  CUTOFF, RETURNING_FROM, SIGNED_CUTOFF, N8N_DOC_ID, N8N_GID, N8N_TAB, ALL_CASES_GID, WORKBOOK_ID,
};
