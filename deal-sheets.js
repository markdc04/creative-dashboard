// Deal terms and Whop payments pushed into the Client Profitability spreadsheet.
// The dashboard already reads this file with OAUTH_CLIENT_ID / OAUTH_CLIENT_SECRET /
// OAUTH_REFRESH_TOKEN (the same credential overview.js uses for from_mark_ppl).
// CLICKUP_API_TOKEN and WHOP_API_KEY stay as optional fallbacks when a client has no row.
const https = require('https');

const SHEET_ID = '1FHWXf3ki-Lkl3RV8zZTm-vpQ6swh2i5qrqRIbX506PM';
const DETAILS_TAB = 'client_details';
const WHOP_TAB = 'whop_payments';
const DETAILS_HEADERS = [
  'client_key', 'clickup_task_id', 'pack_leads', 'amount_paid', 'paid_date', 'price_per_lead',
  'cap', 'cap_period', 'delivery_pace', 'state', 'campaign_start', 'date_resumed', 'ad_budget',
  'branded_lp', 'generic_lp', 'renewal_note', 'current_terms_raw', 'last_invoice_no',
  'last_invoice_amount', 'last_invoice_paid', 'synced_at',
];
const WHOP_HEADERS = [
  'client_key', 'whop_member', 'membership_status', 'last_payment_date', 'last_payment_amount',
  'payment_status', 'synced_at',
];
const TTL_MS = 5 * 60 * 1000;

let token = null, tokenExpiry = 0;
let cache = { at: 0, details: null, whop: null, detailsError: null, whopError: null };

function sheetKey(key) {
  if (key === 'sasooness-wa' || key === 'sasooness-az') return 'sasooness';
  if (key === 'walker-agency') return 'walker';
  return String(key || '').trim().toLowerCase();
}
function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
  return isFinite(n) ? n : null;
}
function text(v) {
  const s = String(v == null ? '' : v).trim();
  return s || null;
}
function records(values) {
  if (!values || values.length < 2) return [];
  const header = values[0].map((h) => String(h || '').trim());
  return values.slice(1).filter((row) => (row || []).some((cell) => String(cell == null ? '' : cell).trim())).map((row) => {
    const out = {};
    header.forEach((name, i) => { if (name) out[name] = row[i] == null ? '' : row[i]; });
    return out;
  });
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

function readRange(range) {
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + SHEET_ID + '/values/' + encodeURIComponent(range) + '?valueRenderOption=FORMATTED_VALUE';
  return getAccessToken().then((t) => new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { Authorization: 'Bearer ' + t } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (res.statusCode >= 400) return reject(new Error((json.error && json.error.message) || ('sheets ' + res.statusCode)));
          resolve(json.values || []);
        } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('sheets request timed out')));
  }));
}

async function refresh() {
  if (!process.env.OAUTH_REFRESH_TOKEN) {
    cache = { at: Date.now(), details: null, whop: null, detailsError: 'no oauth', whopError: 'no oauth' };
    return cache;
  }
  if (cache.at && Date.now() - cache.at < TTL_MS && !cache.detailsError && !cache.whopError) return cache;
  const next = { at: Date.now(), details: null, whop: null, detailsError: null, whopError: null };
  try { next.details = records(await readRange("'" + DETAILS_TAB + "'!A1:U500")); }
  catch (err) { next.detailsError = err.message; }
  try { next.whop = records(await readRange("'" + WHOP_TAB + "'!A1:G500")); }
  catch (err) { next.whopError = err.message; }
  cache = next;
  return cache;
}

function detailRecord(row) {
  const fields = {
    packLeads: num(row.pack_leads),
    amountPaid: num(row.amount_paid),
    paidDate: text(row.paid_date),
    pricePerLead: num(row.price_per_lead),
    cap: num(row.cap),
    capPeriod: text(row.cap_period),
    pace: text(row.delivery_pace),
    state: text(row.state),
    renewalNote: text(row.renewal_note),
    lastInvoiceNo: text(row.last_invoice_no),
    lastInvoiceAmount: num(row.last_invoice_amount),
    lastInvoicePaid: text(row.last_invoice_paid),
  };
  if (fields.cap == null) fields.cap = fields.packLeads;
  const parsed = Object.values(fields).some((v) => v != null) || !!text(row.current_terms_raw);
  const key = text(row.client_key);
  const raw = text(row.current_terms_raw) || '';
  // J Fine moved from a prepaid lead pack to a signed-case deal. Blank pack
  // fields, or leftover "75 leads at $265" / "72 leads" text in current_terms_raw,
  // must not put a lead cap back on this row.
  if (key === 'jfine' || (fields.packLeads == null && fields.pricePerLead == null && /signed[\s-]*case/i.test(raw))) {
    if (key === 'jfine') {
      fields.packLeads = null;
      fields.pricePerLead = null;
      fields.cap = null;
      fields.capPeriod = null;
    }
  }
  const signedFromRaw = raw.match(/(\d+)\s+signed[\s-]*cases?/i);
  if (signedFromRaw && fields.packLeads == null && fields.pricePerLead == null && fields.cap == null) {
    fields.signedGoal = Number(signedFromRaw[1]);
  }
  if (key === 'jfine' && !(fields.signedGoal > 0)) fields.signedGoal = 6;
  // All three blank: do not invent a pack size or a price. Downstream progress
  // bars must skip the row's goal rather than divide by zero.
  fields.uncapped = fields.packLeads == null && fields.pricePerLead == null && fields.cap == null;
  const taskId = text(row.clickup_task_id);
  return {
    key: text(row.client_key),
    source: 'sheet',
    taskId,
    taskUrl: taskId ? 'https://app.clickup.com/t/' + taskId : '',
    parsed,
    syncedAt: text(row.synced_at),
    fields,
    raw: text(row.current_terms_raw) || '',
    onboarding: {
      campaignStart: text(row.campaign_start),
      dateResumed: text(row.date_resumed),
      adBudget: num(row.ad_budget),
      brandedLanding: text(row.branded_lp),
      genericLanding: text(row.generic_lp),
    },
  };
}

function detailsForKeys(keys) {
  if (!cache.details) return [];
  const seen = new Set();
  const out = [];
  for (const key of keys || []) {
    const want = sheetKey(key);
    if (!want || seen.has(want)) continue;
    seen.add(want);
    const row = cache.details.find((r) => String(r.client_key || '').trim().toLowerCase() === want);
    if (row) out.push(detailRecord(row));
  }
  return out;
}

function whopForKey(key) {
  if (!cache.whop) return null;
  const want = sheetKey(key);
  const row = cache.whop.find((r) => String(r.client_key || '').trim().toLowerCase() === want);
  if (!row) return null;
  const status = text(row.payment_status) || text(row.membership_status) || '';
  return {
    connected: true,
    source: 'sheet',
    matched: true,
    label: status || 'paid',
    status,
    membershipStatus: text(row.membership_status),
    lastPaymentDate: text(row.last_payment_date),
    lastPaymentAmount: num(row.last_payment_amount),
    currency: 'USD',
    member: text(row.whop_member),
    syncedAt: text(row.synced_at),
  };
}

function detailsReady() { return Array.isArray(cache.details) && !cache.detailsError; }
function whopReady() { return Array.isArray(cache.whop) && !cache.whopError; }

module.exports = {
  SHEET_ID, DETAILS_TAB, WHOP_TAB, DETAILS_HEADERS, WHOP_HEADERS,
  sheetKey, records, detailRecord, refresh, detailsForKeys, whopForKey, detailsReady, whopReady,
};
