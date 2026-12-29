// PA overflow leads from "PPL Overflow Leads Tracker - Lead Prosper",
// Overflow Details tab. These are KM Law (PA) leads that hit the daily or
// monthly cap (Marvin Gunn on Dec 2 is the December example) and moved to
// Walker. Their share of the shared PA campaign stays with Walker PPL, so
// they count in the CPL denominator and not as KM or J Fine leads.
// Sasoones (WA) overflow is a different campaign and is ignored here.
// The workbook is private, so a failed public CSV export falls back to OAuth.
const https = require('https');
const { csvUrl, fetchText, parseCSVRows, toISODate } = require('./csv-utils');
const math = require('./shared/client-math');

const OVERFLOW_DOC_ID = '1qjdiA-iVC1hN7VcnTfXxXh5zpYa4twCjj0vJ04VpZn8';
const OVERFLOW_GID = '1010840988';
const OVERFLOW_TAB = 'Overflow Details';
const PA_CAMPAIGN_ID = math.PA_SHARED_CAMPAIGN_ID;

let cache = { leads: [], updatedAt: null, lastError: null };
let token = null, tokenExpiry = 0;
const cachedTabRanges = new Map();

function oauthConfigured() {
  return !!(process.env.OAUTH_CLIENT_ID && process.env.OAUTH_CLIENT_SECRET && process.env.OAUTH_REFRESH_TOKEN);
}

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
          token = json.access_token;
          tokenExpiry = Date.now() + (json.expires_in || 3600) * 1000;
          resolve(token);
        } catch (err) { reject(err); }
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
          if (res.statusCode >= 400) return reject(new Error((json.error && json.error.message) || ('sheets ' + res.statusCode)));
          resolve(json);
        } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('sheets request timed out')));
  }));
}

function fetchTabValues() {
  const key = OVERFLOW_DOC_ID + ':' + OVERFLOW_GID;
  const rangeReady = cachedTabRanges.has(key)
    ? Promise.resolve(cachedTabRanges.get(key))
    : getJson(`https://sheets.googleapis.com/v4/spreadsheets/${OVERFLOW_DOC_ID}?fields=${encodeURIComponent('sheets.properties')}`).then((meta) => {
      const found = (meta.sheets || []).find((s) => String(((s || {}).properties || {}).sheetId) === OVERFLOW_GID);
      const title = (found && found.properties && found.properties.title) || OVERFLOW_TAB;
      const range = `'${String(title).replace(/'/g, "''")}'!A:AI`;
      cachedTabRanges.set(key, range);
      return range;
    });
  return rangeReady.then((range) => getJson(
    `https://sheets.googleapis.com/v4/spreadsheets/${OVERFLOW_DOC_ID}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`
  ).then((j) => j.values || []));
}

function looksLikeCsv(text) {
  return !!(text && !String(text).trimStart().startsWith('<'));
}

async function fetchOverflowRows() {
  let csvErr = null;
  try {
    const csv = await fetchText(csvUrl(OVERFLOW_GID, OVERFLOW_DOC_ID));
    if (looksLikeCsv(csv)) return parseCSVRows(csv);
    csvErr = new Error('CSV is not readable');
  } catch (err) {
    csvErr = err;
  }
  if (!oauthConfigured()) throw csvErr;
  console.warn(`[${new Date().toISOString()}] PA overflow CSV failed (${csvErr.message}) — trying Sheets API`);
  return fetchTabValues();
}

function headerIndex(rows) {
  for (let i = 0; i < (rows || []).length; i++) {
    const cells = (rows[i] || []).map((c) => String(c || '').trim().toLowerCase());
    if (cells.includes('overflow date (pt)') && cells.includes('original campaign')) return i;
  }
  return -1;
}

function isPaOverflow(campaign, utm) {
  return /km law\s*\(pa\)/i.test(campaign || '') || String(utm || '').trim() === PA_CAMPAIGN_ID;
}

function parseOverflowRows(rows) {
  const headerAt = headerIndex(rows);
  if (headerAt < 0) return [];
  const headers = (rows[headerAt] || []).map((h) => String(h || '').trim());
  const col = (name) => headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  const iDate = col('Overflow Date (PT)');
  const iId = col('Original Lead ID');
  const iFirst = col('First Name');
  const iLast = col('Last Name');
  const iEmail = col('Email');
  const iCampaign = col('Original Campaign');
  const iUtm = col('UTM Campaign');
  const iLater = col('Later Accepted by Original Buyer');
  const leads = [];
  const seen = new Set();
  for (const row of (rows || []).slice(headerAt + 1)) {
    const campaign = String((row && row[iCampaign]) || '').trim();
    const utm = String((row && row[iUtm]) || '').trim();
    if (!isPaOverflow(campaign, utm)) continue;
    // Rejected by Walker, then accepted back into KM Law (PA): already a KM lead.
    if (iLater >= 0 && /^yes$/i.test(String((row && row[iLater]) || '').trim())) continue;
    const date = toISODate(String((row && row[iDate]) || '').trim());
    if (!date) continue;
    const id = String((row && row[iId]) || '').trim()
      || String((row && row[iEmail]) || '').trim().toLowerCase()
      || [row && row[iFirst], row && row[iLast], date].join('|');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = [row && row[iFirst], row && row[iLast]].map((v) => String(v || '').trim()).filter(Boolean).join(' ');
    leads.push({ date, id, name, email: String((row && row[iEmail]) || '').trim().toLowerCase() });
  }
  return leads;
}

function parseOverflowCsv(csv) {
  return parseOverflowRows(parseCSVRows(csv));
}

function leadsByDate(leads) {
  const m = new Map();
  for (const l of leads || []) {
    if (!l.date) continue;
    m.set(l.date, (m.get(l.date) || 0) + 1);
  }
  return m;
}

async function pollAll() {
  try {
    const leads = parseOverflowRows(await fetchOverflowRows());
    cache.leads = leads;
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = err.message;
    console.warn(`[${new Date().toISOString()}] PA overflow leads failed (${err.message}) — keeping last known-good`);
  }
}

function getLeadsByDate() { return leadsByDate(cache.leads); }
function getData() { return { leads: cache.leads, updatedAt: cache.updatedAt, lastError: cache.lastError }; }

module.exports = {
  pollAll: require('./poll-schedule').singleFlight(pollAll),
  getData, getLeadsByDate, parseOverflowRows, parseOverflowCsv, leadsByDate,
  OVERFLOW_DOC_ID, OVERFLOW_GID, OVERFLOW_TAB,
};
