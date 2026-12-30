// Shared Google-Sheets-as-CSV fetch/parse helpers, used by both the main creative tracker and
// the Sasooness module.
const https = require('https');

function csvUrl(gid, docId) {
  return `https://docs.google.com/spreadsheets/d/${docId}/export?format=csv&gid=${gid}`;
}

// Public sheet CSV exports (and gviz `out:csv`). YouTube watch pages and /htmlview are HTML
// on purpose, so only these URLs reject an HTML body.
function urlExpectsCsv(url) {
  return /(?:[?&]format=csv\b)|(?:[?&]tqx=out:csv\b)/i.test(String(url || ''));
}

function stripBom(text) {
  if (typeof text !== 'string' || !text) return text;
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

// Google answers a throttled or blocked CSV fetch with an HTML page (often HTTP 200):
// `<!DOCTYPE html>`, `<html>`, `<title>`, or another tag. A real sheet export does not
// start with `<`.
function looksLikeHtml(text) {
  const head = stripBom(String(text || '')).trimStart().slice(0, 800).toLowerCase();
  // `<!doctype`, `<html>`, `<title>`, or any other tag.
  return /^<[a-z!/?]/.test(head);
}

const RETRYABLE_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
  'EPROTO', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED',
]);

function isRetryableError(err) {
  if (!err) return false;
  if (err.retryable === false) return false;
  if (err.htmlInsteadOfCsv) return true;
  const status = err.statusCode;
  if (status === 429 || status === 408 || (status >= 500 && status <= 599)) return true;
  if (err.code && RETRYABLE_CODES.has(err.code)) return true;
  const msg = String(err.message || '').toLowerCase();
  return /timed out|socket hang up|econnreset|eproto|tls|secure tls|network socket disconnected|epipe/.test(msg);
}

function retryAfterMs(headers) {
  const raw = headers && (headers['retry-after'] || headers['Retry-After']);
  if (raw == null || raw === '') return 0;
  const secs = Number(raw);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(String(raw));
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  return 0;
}

// attempt is the try that just failed (1, then 2). Capped so a Retry-After cannot stall a poll.
function retryDelayMs(attempt, err) {
  const exp = 400 * (2 ** (Math.max(1, attempt) - 1));
  const jitter = Math.floor(Math.random() * 250);
  let wait = exp + jitter;
  if (err && err.retryAfterMs) wait = Math.max(wait, err.retryAfterMs);
  return Math.min(wait, 8000);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logFetchFailure(url, err) {
  const status = err && err.statusCode ? err.statusCode : 'n/a';
  const body = err && err.body != null ? String(err.body) : '';
  const snippet = body && (looksLikeHtml(body) || (err && err.statusCode >= 400))
    ? body.replace(/\s+/g, ' ').trim().slice(0, 200)
    : '';
  const where = String(url || '').replace(/[\r\n]/g, '');
  console.error(`[${new Date().toISOString()}] fetchText failed status=${status} ${where}${snippet ? ' body: ' + snippet : ''}${err && err.message ? ' — ' + err.message : ''}`);
}

function fetchOnce(url, redirectsLeft, extraHeaders, expectCsv) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const ok = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let req;
    try {
      req = https.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          ...extraHeaders,
        },
      }, (res) => {
        const status = res.statusCode || 0;
        const location = res.headers && res.headers.location;
        if (status >= 300 && status < 400 && location && redirectsLeft > 0) {
          res.resume();
          fetchOnce(location, redirectsLeft - 1, extraHeaders, expectCsv).then(ok, fail);
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('error', fail);
        res.on('end', () => {
          const data = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            const err = new Error('HTTP ' + status);
            err.statusCode = status;
            err.body = data.slice(0, 500);
            err.retryable = status === 429 || status === 408 || status >= 500;
            err.retryAfterMs = retryAfterMs(res.headers);
            return fail(err);
          }
          if (expectCsv && looksLikeHtml(data)) {
            const err = new Error('the response was not a CSV (HTTP ' + status + ')');
            err.statusCode = status;
            err.body = data.slice(0, 500);
            err.htmlInsteadOfCsv = true;
            err.retryable = true;
            return fail(err);
          }
          ok(data);
        });
      });
    } catch (err) {
      fail(err);
      return;
    }
    req.on('error', (err) => {
      if (isRetryableError(err)) err.retryable = true;
      fail(err);
    });
    req.setTimeout(20000, () => {
      const err = new Error('request timed out');
      err.code = 'ETIMEDOUT';
      err.retryable = true;
      req.destroy(err);
    });
  });
}

// Public CSV / gviz / htmlview. Used when OAuth is not configured, and as a
// fallback if the authenticated Sheets API read fails.
function fetchPublicText(url, redirects = 5, extraHeaders = {}) {
  const expectCsv = urlExpectsCsv(url);
  const maxAttempts = 3;
  let lastErr = null;
  const run = async () => {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fetchOnce(url, redirects, extraHeaders, expectCsv);
      } catch (err) {
        lastErr = err;
        if (!isRetryableError(err) || attempt === maxAttempts) break;
        await sleep(retryDelayMs(attempt, err));
      }
    }
    logFetchFailure(url, lastErr);
    throw lastErr || new Error('fetch failed');
  };
  return run();
}

function sheetBackoffKey(url) {
  const sheetsRead = require('./sheets-read');
  const spec = sheetsRead.parseSheetUrl(url);
  return spec ? spec.docId : null;
}

// Google Sheet CSV, gviz, and htmlview URLs go through the authenticated Sheets
// API when OAuth is configured. YouTube and every other URL stay on the public
// fetch. Public export is only the fallback. Permission failures back off so a
// 403 workbook is not retried every poll; a sheet that still works publicly is
// not backed off.
function fetchText(url, redirects = 5, extraHeaders = {}) {
  const sheetsRead = require('./sheets-read');
  const backoff = require('./permission-backoff');
  const key = sheetBackoffKey(url);
  if (key && backoff.blocked(key)) {
    const wait = Math.ceil(backoff.remainingMs(key) / 1000);
    const prev = backoff.lastError(key);
    const err = new Error('sheet permission backoff (' + wait + 's left)' + (prev && prev.message ? ': ' + prev.message : ''));
    err.statusCode = (prev && prev.statusCode) || 403;
    err.retryable = false;
    return Promise.reject(err);
  }
  const succeed = (text) => {
    if (key) backoff.noteSuccess(key);
    return text;
  };
  const fail = (err) => {
    if (key) backoff.notePermissionFailure(key, err);
    throw err;
  };
  if (sheetsRead.parseSheetUrl(url) && sheetsRead.oauthConfigured()) {
    return sheetsRead.readSheetUrl(url).then((text) => {
      if (text == null) return fetchPublicText(url, redirects, extraHeaders).then(succeed, fail);
      return succeed(text);
    }).catch((err) => {
      console.warn(`[${new Date().toISOString()}] Sheets API read failed for ${String(url || '').replace(/[\r\n]/g, '')} (${err.message}) — trying the public export`);
      return fetchPublicText(url, redirects, extraHeaders).then(succeed, fail);
    });
  }
  return fetchPublicText(url, redirects, extraHeaders).then(succeed, fail);
}

// Minimal RFC4180-ish CSV parser (handles quoted fields with commas/newlines/escaped quotes).
function parseCSV(text) {
  text = stripBom(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c === '\r') { /* skip */ }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .filter((r) => r.some((v) => v && v.trim() !== ''))
    .map((r) => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = (r[idx] || '').trim(); });
      return obj;
    });
}

// Row-array variant of parseCSV, for sheets with duplicate column headers (e.g. two client
// blocks side by side sharing the same header text) where header-keyed objects would collide.
function parseCSVRows(text) {
  text = stripBom(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c === '\r') { /* skip */ }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Last 10 digits of a phone number, so "(520) 788-1737" and "15207881737" are the same number.
function phone10(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

function num(v) {
  if (v == null) return 0;
  const n = parseFloat(String(v).replace(/[$,%]/g, ''));
  return isNaN(n) ? 0 : n;
}

// Google's Day column is ISO (YYYY-MM-DD); Meta/CRM exports use M/D/YYYY. Normalize everything
// to ISO so date-range math never has to guess a format.
function toISODate(v) {
  if (!v) return '';
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v);
  if (mdy) return `${mdy[3]}-${String(mdy[1]).padStart(2, '0')}-${String(mdy[2]).padStart(2, '0')}`;
  return '';
}

module.exports = { csvUrl, fetchText, parseCSV, parseCSVRows, num, toISODate, phone10, isRetryableError };
