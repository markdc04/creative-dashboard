// KM Law Firm PLLC — signed cases come from the "Getloud Active Client" workbook's ALL CLIENT
// CASES tab (KM's own block). Leads before CUTOFF come from that workbook's ALL LEADS tab
// (Sub account "km law", one row per person). Leads on and after CUTOFF come from the
// "KM Law (PA)" tab of a separate workbook, counted as raw rows. Ad spend is the KM Law Meta
// campaign (shared Meta export) plus the Google campaign that includes KM, filtered out of the
// main tracker's already-fetched spend. The fee and ad budget still come from the KM Law tab.
const https = require('https');
const { csvUrl, fetchText, parseCSVRows, parseCSV, num, toISODate, phone10 } = require('./csv-utils');
const { metaDailyFor } = require('./meta-spend');

const WORKBOOK_ID = '1rYN9P0oVlEwlxpk53ZqDDGIcZ9154bm-k709KUMIT_A';
const ALL_LEADS_GID = '1706081278';
const ALL_CASES_GID = '722868032';
// KM Law tab: holds the per-lead marketing fee ("$/Lead") and the monthly "AD Budget".
const KM_TAB_GID = '0';
// "Walker PPL Leads - loudrnwcpa", tab "KM Law (PA)". Not a public sheet (CSV export is 401),
// so pollAll reads it with the dashboard OAuth credential. The whole tab is KM Law.
const NEW_LEADS_DOC_ID = '1yu4UlX3wwe11NZvDO1RZ2S5vFMAcGHTOISRNVULq1l0';
const NEW_LEADS_TAB = 'KM Law (PA)';
const NEW_LEADS_GID = '322714212';
const CUTOFF = '2026-10-06';

const CAMPAIGN_PATTERN = /\bKM\b/i;

let cache = { cases: [], leadsDaily: [], googleDaily: [], metaDaily: [], settings: { feePerLead: 35, monthlyAdBudget: 20000 }, updatedAt: null, lastError: null };
let adNames = new Map(); // adId -> ad name, learned from the main tracker's rows

function updateGoogleSpend(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (r.adId && r.adName) adNames.set(String(r.adId), r.adName);
    if (r.platform !== 'GOOGLE' || !CAMPAIGN_PATTERN.test(r.campaignName || '')) continue;
    byDate.set(r.date, (byDate.get(r.date) || 0) + r.spend);
  }
  cache.googleDaily = [...byDate.entries()].map(([date, spend]) => ({ date, spend: Math.round(spend * 100) / 100 })).sort((a, b) => (a.date < b.date ? -1 : 1));
  cache.updatedAt = Date.now();
}

// KM's block is the first eight columns of ALL CLIENT CASES (other clients sit to the right).
// The AD column holds either an ad ID or a plain ad name; IDs are resolved to names when known.
function parseCases(csv) {
  const byKey = new Map();
  const clean = (v) => String(v || '').replace(/[\u200b\ufeff]/g, '').trim();
  for (const r of parseCSVRows(csv).slice(2)) {
    const [intake, conversion, name, email, , , ad] = r.map(clean);
    if (!toISODate(conversion) || !name) continue;
    const rawKey = email.toLowerCase();
    // One signed case per person. Different people can share one email (Skylur, Reauchean and
    // Charles Epps; Shanna and Gabrielle Lawrence; Mark and Ronald Schrecengost), and some rows
    // carry no email or a placeholder like "Not in body" — so the key is email + name, never the
    // email alone, and a row without an email still counts. A person entered twice (same email,
    // same name) is still one case, dated by the earlier conversion.
    const key = (rawKey.includes('@') ? rawKey : '') + '|' + name.toLowerCase().replace(/\s+/g, ' ');
    const c = { name, email: rawKey, intakeDate: toISODate(intake), conversionDate: toISODate(conversion), ad };
    const prev = byKey.get(key);
    if (!prev || c.conversionDate < prev.conversionDate) byKey.set(key, c);
  }
  return [...byKey.values()];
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

// One lead per person (earliest date), matching on email OR phone since the same person is often
// entered twice under different emails, reduced to per-day counts so no contact details reach the
// browser. Only dates before CUTOFF are kept from this series; on/after CUTOFF, parseKmLeadsSheet
// supplies the raw row counts instead.
function parseLeadsDaily(csv) {
  const people = []; // { date }
  const byEmail = new Map();
  const byPhone = new Map();
  for (const r of parseCSV(csv)) {
    if ((r['Sub account'] || '').trim().toLowerCase() !== 'km law') continue;
    const date = toISODate(r['Date']);
    const email = (r['Email'] || '').trim().toLowerCase();
    const phone = phone10(r['Phone']);
    const key = email || phone || r['GHL Contact ID'] || '';
    if (!date || !key) continue;
    const existing = (email && byEmail.get(email)) || (phone && byPhone.get(phone)) || null;
    const person = existing || { date };
    if (!existing) people.push(person);
    else if (date < person.date) person.date = date;
    if (email) byEmail.set(email, person);
    if (phone) byPhone.set(phone, person);
  }
  const byDate = new Map();
  for (const p of people) byDate.set(p.date, (byDate.get(p.date) || 0) + 1);
  return [...byDate.entries()].map(([date, leads]) => ({ date, leads })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Reads use the dashboard's read-only Sheets credential (OAUTH_CLIENT_ID/SECRET/REFRESH_TOKEN),
// same token exchange as overview.js. The new workbook is not shared publicly.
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

// Every data row is a lead. No Sub account filter and no email/phone dedup — a person entered
// twice counts twice. Date cells look like "2026-10-06 4:03:08"; the day is the first 10 chars.
function parseKmLeadsSheet(values) {
  const byDate = new Map();
  const rows = values || [];
  if (!rows.length) return [];
  const headers = (rows[0] || []).map((h) => String(h || '').trim());
  const dateCol = headers.indexOf('Date');
  const col = dateCol === -1 ? 0 : dateCol;
  for (const row of rows.slice(1)) {
    const date = String((row && row[col]) || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    byDate.set(date, (byDate.get(date) || 0) + 1);
  }
  return [...byDate.entries()].map(([date, leads]) => ({ date, leads })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Old deduped counts strictly before CUTOFF, new-tab raw counts on and after it.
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
  const newDaily = parseKmLeadsSheet(newValues);
  if (!newDaily.some((r) => r.date >= CUTOFF)) return { leadsDaily: previous, reason: 'no rows on/after ' + CUTOFF };
  const oldDaily = parseLeadsDaily(leadsCsv);
  const preCutoffDays = oldDaily.filter((r) => r.date < CUTOFF).length;
  const combined = combineLeadsDaily(oldDaily, newDaily);
  if (preCutoffDays < 30 || combined.length < 30) {
    return { leadsDaily: previous, reason: 'old ' + preCutoffDays + ' days before cutoff, combined ' + combined.length + ' days' };
  }
  return { leadsDaily: combined, reason: '' };
}

async function pollAll() {
  try {
    const [casesCsv, leadsCsv, kmTabCsv, metaDaily] = await Promise.all([
      fetchText(csvUrl(ALL_CASES_GID, WORKBOOK_ID)),
      fetchText(csvUrl(ALL_LEADS_GID, WORKBOOK_ID)),
      fetchText(csvUrl(KM_TAB_GID, WORKBOOK_ID)),
      metaDailyFor(CAMPAIGN_PATTERN),
    ]);
    const cases = parseCases(casesCsv);
    // A broken export (sharing turned off, formula error) comes back tiny or as HTML — keep the
    // last good data rather than blanking the page. Cases, fee, budget, and spend still update
    // when only the new leads workbook fails.
    if (cases.length >= 20) cache.cases = cases; else console.warn(`[${new Date().toISOString()}] KM cases tab looks broken (${cases.length}) — keeping last known-good`);
    const settings = parseSettings(kmTabCsv);
    cache.settings = { feePerLead: settings.feePerLead || cache.settings.feePerLead, monthlyAdBudget: settings.monthlyAdBudget || cache.settings.monthlyAdBudget };
    cache.metaDaily = metaDaily;
    try {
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
      console.warn(`[${new Date().toISOString()}] KM new leads sheet failed (${err.message}) — keeping last known-good leads`);
    }
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = err.message;
    console.error('KM poll error:', err.message);
  }
}

function getData() {
  const cases = cache.cases.map((c) => ({ ...c, adName: adNames.get(c.ad) || c.ad }));
  return { cases, leadsDaily: cache.leadsDaily, googleDaily: cache.googleDaily, metaDaily: cache.metaDaily, settings: cache.settings, updatedAt: cache.updatedAt, lastError: cache.lastError, newSheetError: cache.newSheetError || null };
}

module.exports = { pollAll, updateGoogleSpend, getData, parseLeadsDaily, parseKmLeadsSheet, combineLeadsDaily, nextLeadsDaily, CUTOFF };
