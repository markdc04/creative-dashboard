// Authenticated Google Sheets reads for the dashboard.
//
// Public CSV / gviz / htmlview / xlsx URLs started returning HTTP 401 once link
// sharing was turned off. Production already has OAUTH_CLIENT_ID / SECRET /
// REFRESH_TOKEN (spreadsheets.readonly), which still reads every workbook the
// account can open. fetchText and the Bryan status-color reader call in here
// first, then fall back to the old public export only if OAuth is missing or
// the API read fails.
//
// CSV output matches the public export closely enough that existing parsers
// keep working: FORMATTED_VALUE cells, header row kept, blank rows kept so
// sheet row numbers stay aligned, RFC4180 quoting.
const https = require('https');
const { withRetry } = require('./walker-rate_limit');

const META_TTL_MS = 30 * 60 * 1000;
const BATCH_WAIT_MS = 25;
const TOKEN_SKEW_MS = 60 * 1000;

let token = null;
let tokenExpiry = 0;
let tokenInflight = null;
const metaCache = new Map(); // docId -> { at, sheets }
const pendingByDoc = new Map();
let transport = defaultTransport;

function oauthConfigured() {
  return !!(process.env.OAUTH_CLIENT_ID && process.env.OAUTH_CLIENT_SECRET && process.env.OAUTH_REFRESH_TOKEN);
}

function setTransport(fn) {
  transport = fn || defaultTransport;
}

function resetForTests() {
  token = null;
  tokenExpiry = 0;
  tokenInflight = null;
  metaCache.clear();
  pendingByDoc.clear();
  transport = defaultTransport;
}

function quoteTitle(title) {
  return "'" + String(title || '').replace(/'/g, "''") + "'";
}

function csvEscape(value) {
  const s = String(value == null ? '' : value);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// Sheets API omits trailing empty cells. Keep blank rows so a later row's
// sheet number still matches the CSV export (Bryan's status colors key off it).
function valuesToCsv(values) {
  return (values || []).map((row) => (row || []).map(csvEscape).join(',')).join('\n');
}

// Large tabs (Walker PPL mirror is ~20k rows) used to convert in one sync pass
// and stall /login on the 0.5 vCPU instance. Yield every couple thousand rows.
async function valuesToCsvAsync(values) {
  const rows = values || [];
  if (rows.length < 2500) return valuesToCsv(rows);
  const parts = [];
  for (let i = 0; i < rows.length; i++) {
    parts.push((rows[i] || []).map(csvEscape).join(','));
    if (i > 0 && i % 2000 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  return parts.join('\n');
}

function htmlviewFromSheets(sheets) {
  return (sheets || []).map((sheet) => {
    const name = String(sheet.title || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return 'items.push({name: "' + name + '", pageUrl: "https://docs.google.com/spreadsheets/d/x/edit#gid=' + sheet.sheetId + '", gid=' + sheet.sheetId + '});';
  }).join('\n');
}

function parseSheetUrl(url) {
  const raw = String(url || '');
  const m = /https?:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/i.exec(raw);
  if (!m) return null;
  const docId = m[1];
  let parsed;
  try { parsed = new URL(raw); } catch (err) { return null; }
  const path = parsed.pathname || '';
  if (/\/export$/i.test(path) || /\/export\?/i.test(raw)) {
    const format = String(parsed.searchParams.get('format') || '').toLowerCase();
    if (format === 'xlsx') return { docId, kind: 'xlsx' };
    if (format === 'csv' || format === '') {
      const gid = parsed.searchParams.get('gid');
      return { docId, kind: 'csv', gid: gid == null || gid === '' ? '0' : String(gid) };
    }
    return null;
  }
  if (/\/gviz\/tq$/i.test(path)) {
    const sheet = parsed.searchParams.get('sheet');
    const gid = parsed.searchParams.get('gid');
    if (sheet) return { docId, kind: 'gviz', sheetName: sheet };
    if (gid != null && gid !== '') return { docId, kind: 'csv', gid: String(gid) };
    return { docId, kind: 'csv', gid: '0' };
  }
  if (/\/htmlview\/?$/i.test(path) || /\/edit$/i.test(path)) {
    return { docId, kind: 'htmlview' };
  }
  return null;
}

function rgbToHex(color) {
  if (!color) return null;
  const r = Math.round((Number(color.red) || 0) * 255);
  const g = Math.round((Number(color.green) || 0) * 255);
  const b = Math.round((Number(color.blue) || 0) * 255);
  if (r === 0 && g === 0 && b === 0) return null;
  return [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function columnIndex(letter) {
  const s = String(letter || 'A').toUpperCase();
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n;
}

function defaultTransport(req) {
  return new Promise((resolve, reject) => {
    const url = new URL(req.url);
    const headers = Object.assign({}, req.headers || {});
    const body = req.body == null ? null : Buffer.from(String(req.body));
    if (body && headers['Content-Length'] == null) headers['Content-Length'] = body.length;
    const request = https.request({
      protocol: url.protocol,
      hostname: url.hostname,
      path: url.pathname + url.search,
      method: req.method || 'GET',
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode || 0, headers: res.headers, body: buf });
      });
    });
    request.on('error', reject);
    request.setTimeout(req.timeoutMs || 90000, () => request.destroy(new Error('sheets request timed out')));
    if (body) request.write(body);
    request.end();
  });
}

function parseJsonBody(res, label) {
  const text = Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body || '');
  let json = null;
  try { json = text ? JSON.parse(text) : {}; } catch (err) {
    const fail = new Error((label || 'sheets') + ' returned non-JSON (HTTP ' + res.status + ')');
    fail.statusCode = res.status;
    fail.body = text.slice(0, 500);
    throw fail;
  }
  if (res.status >= 400) {
    const msg = (json.error && (json.error.message || json.error.status)) || ('HTTP ' + res.status);
    const fail = new Error((label || 'sheets') + ' ' + res.status + ': ' + msg);
    fail.statusCode = res.status;
    fail.body = text.slice(0, 500);
    fail.retryable = res.status === 429 || res.status === 408 || res.status >= 500;
    throw fail;
  }
  return json;
}

async function getAccessToken() {
  if (token && Date.now() < tokenExpiry - TOKEN_SKEW_MS) return token;
  if (tokenInflight) return tokenInflight;
  tokenInflight = (async () => {
    const body = new URLSearchParams({
      client_id: process.env.OAUTH_CLIENT_ID,
      client_secret: process.env.OAUTH_CLIENT_SECRET,
      refresh_token: process.env.OAUTH_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }).toString();
    const res = await transport({
      method: 'POST',
      url: 'https://oauth2.googleapis.com/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      timeoutMs: 15000,
    });
    const json = parseJsonBody(res, 'token');
    if (!json.access_token) throw new Error('token refresh failed');
    token = json.access_token;
    tokenExpiry = Date.now() + (json.expires_in || 3600) * 1000;
    return token;
  })();
  try {
    return await tokenInflight;
  } finally {
    tokenInflight = null;
  }
}

async function apiGet(url, label) {
  return withRetry(async () => {
    const access = await getAccessToken();
    const res = await transport({
      method: 'GET',
      url,
      headers: { Authorization: 'Bearer ' + access },
      timeoutMs: 90000,
    });
    if (res.status === 401) {
      token = null;
      tokenExpiry = 0;
    }
    return parseJsonBody(res, label || 'sheets');
  });
}

function sheetsFromMeta(json) {
  const sheets = [];
  for (const sheet of json.sheets || []) {
    const props = (sheet || {}).properties || {};
    if (props.sheetId == null || !props.title) continue;
    sheets.push({
      sheetId: String(props.sheetId),
      title: String(props.title),
      index: Number.isFinite(props.index) ? props.index : sheets.length,
    });
  }
  sheets.sort((a, b) => a.index - b.index);
  return sheets;
}

async function loadMeta(docId, force) {
  const cached = metaCache.get(docId);
  if (!force && cached && Date.now() - cached.at < META_TTL_MS) return cached.sheets;
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + docId
    + '?fields=' + encodeURIComponent('sheets.properties(sheetId,title,index)');
  const json = await apiGet(url, 'sheets metadata');
  const sheets = sheetsFromMeta(json);
  if (!sheets.length) throw new Error('workbook metadata had no tabs');
  metaCache.set(docId, { at: Date.now(), sheets });
  return sheets;
}

function resolveTitle(sheets, spec) {
  if (spec.sheetName) {
    const exact = sheets.find((s) => s.title === spec.sheetName);
    if (exact) return exact.title;
    const lower = String(spec.sheetName).toLowerCase();
    const loose = sheets.find((s) => s.title.toLowerCase() === lower);
    if (loose) return loose.title;
    return spec.sheetName;
  }
  const gid = spec.gid == null ? '0' : String(spec.gid);
  const found = sheets.find((s) => s.sheetId === gid);
  if (found) return found.title;
  if (gid === '0' && sheets[0]) return sheets[0].title;
  throw new Error('no tab with gid ' + gid);
}

function rangeForTitle(title) {
  return quoteTitle(title);
}

async function batchGetValues(docId, titles) {
  if (!titles.length) return new Map();
  const params = new URLSearchParams();
  params.set('valueRenderOption', 'FORMATTED_VALUE');
  params.set('majorDimension', 'ROWS');
  for (const title of titles) params.append('ranges', rangeForTitle(title));
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + docId + '/values:batchGet?' + params.toString();
  const json = await apiGet(url, 'sheets batchGet');
  const out = new Map();
  const ranges = json.valueRanges || [];
  titles.forEach((title, i) => {
    const block = ranges[i] || {};
    out.set(title, block.values || []);
  });
  return out;
}

function flushDoc(docId) {
  const bucket = pendingByDoc.get(docId);
  if (!bucket) return;
  bucket.timer = null;
  if (bucket.flushing) return;
  const items = bucket.items.splice(0, bucket.items.length);
  if (!items.length) return;
  bucket.flushing = true;
  (async () => {
    try {
      let sheets;
      try { sheets = await loadMeta(docId, false); }
      catch (err) {
        metaCache.delete(docId);
        sheets = await loadMeta(docId, true);
      }
      const titles = [];
      const titleByItem = [];
      for (const item of items) {
        let title;
        try { title = resolveTitle(sheets, item.spec); }
        catch (err) {
          metaCache.delete(docId);
          sheets = await loadMeta(docId, true);
          title = resolveTitle(sheets, item.spec);
        }
        titleByItem.push(title);
        if (!titles.includes(title)) titles.push(title);
      }
      let valuesByTitle;
      try { valuesByTitle = await batchGetValues(docId, titles); }
      catch (err) {
        if (!/unable to parse range|not found/i.test(String(err && err.message))) throw err;
        metaCache.delete(docId);
        sheets = await loadMeta(docId, true);
        titles.length = 0;
        for (let i = 0; i < items.length; i++) {
          const title = resolveTitle(sheets, items[i].spec);
          titleByItem[i] = title;
          if (!titles.includes(title)) titles.push(title);
        }
        valuesByTitle = await batchGetValues(docId, titles);
      }
      for (let i = 0; i < items.length; i++) {
        const csv = await valuesToCsvAsync(valuesByTitle.get(titleByItem[i]) || []);
        items[i].resolve(csv);
      }
    } catch (err) {
      items.forEach((item) => item.reject(err));
    } finally {
      bucket.flushing = false;
      if (bucket.items.length) {
        bucket.timer = setTimeout(() => flushDoc(docId), BATCH_WAIT_MS);
      }
    }
  })();
}

function enqueueCsv(docId, spec) {
  return new Promise((resolve, reject) => {
    let bucket = pendingByDoc.get(docId);
    if (!bucket) {
      bucket = { items: [], timer: null, flushing: false };
      pendingByDoc.set(docId, bucket);
    }
    bucket.items.push({ spec, resolve, reject });
    if (!bucket.timer && !bucket.flushing) {
      bucket.timer = setTimeout(() => flushDoc(docId), BATCH_WAIT_MS);
    }
  });
}

async function readSheetUrl(url) {
  const spec = parseSheetUrl(url);
  if (!spec) return null;
  if (!oauthConfigured()) return null;
  if (spec.kind === 'htmlview') {
    const sheets = await loadMeta(spec.docId, false);
    return htmlviewFromSheets(sheets);
  }
  if (spec.kind === 'xlsx') {
    throw new Error('xlsx reads use readColumnColors');
  }
  return enqueueCsv(spec.docId, spec);
}

// Same Map<rowNumber, hex|null> the public xlsx parser returned. Reads the
// first tab, matching Google's xlsx export of sheet1.
async function readColumnColors(docId, column) {
  const sheets = await loadMeta(docId, false);
  const first = sheets[0];
  if (!first) throw new Error('workbook has no tabs');
  const col = String(column || 'A').toUpperCase();
  const range = quoteTitle(first.title) + '!' + col + ':' + col;
  const fields = 'sheets.data.rowData.values(effectiveFormat.textFormat.foregroundColor,userEnteredFormat.textFormat.foregroundColor)';
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + docId
    + '?includeGridData=true'
    + '&ranges=' + encodeURIComponent(range)
    + '&fields=' + encodeURIComponent(fields);
  const json = await apiGet(url, 'sheets grid');
  const rowData = ((((json.sheets || [])[0] || {}).data || [])[0] || {}).rowData || [];
  const result = new Map();
  rowData.forEach((row, idx) => {
    const cell = ((row || {}).values || [])[0] || {};
    const color = ((cell.effectiveFormat || {}).textFormat || {}).foregroundColor
      || ((cell.userEnteredFormat || {}).textFormat || {}).foregroundColor
      || null;
    result.set(idx + 1, rgbToHex(color));
  });
  return result;
}

module.exports = {
  oauthConfigured,
  parseSheetUrl,
  valuesToCsv,
  valuesToCsvAsync,
  htmlviewFromSheets,
  readSheetUrl,
  readColumnColors,
  loadMeta,
  setTransport,
  resetForTests,
  columnIndex,
};
