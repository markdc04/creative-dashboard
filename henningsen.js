// Henningsen Injury Attorneys (GA) — a qualified-leads PPL client. The campaign
// is run only for this firm, so ad spend is the campaign's own daily cost from
// the launch date, not a share of a shared Walker campaign.
//
// Leads come from "Henningsen – Client Lead Pack Tracker (Loudr)". That workbook
// is private (public CSV export is HTTP 401), so tabs and rows are read with the
// dashboard OAuth credential. Every tab named "Pack NN …" is loaded; Summary is
// ignored. Header sits under the pack banner:
//   Lead ID, Date received, Name, Phone, State, Case type, Status, Last contact, Notes
const https = require('https');
const { parseCSVRows, toISODate, phone10 } = require('./csv-utils');
const packConfig = require('./shared/pack-config');

const PACK_DOC_ID = packConfig.henningsen.trackerDocId;
const KNOWN_PACKS = packConfig.henningsen.fallbackPackTabs.map((t) => ({ gid: t.gid, name: t.title }));
const PACK_TAB_TTL_MS = 60 * 60 * 1000;
const START_DATE = packConfig.henningsen.cycleStart;
const CAMPAIGN_ID = '24653638002';
const CAMPAIGN_NAME = 'GA Performance - YT - LF - 12 21 26';
const LANDING_PAGE = 'https://wgga.getautoreliefassistance.com';

let cache = {
  leads: [], spendDaily: [], campaignName: CAMPAIGN_NAME,
  updatedAt: null, lastError: null,
};
let packTabCache = null;
let token = null, tokenExpiry = 0;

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

function isTest(...vals) { return vals.some((v) => /\btest\b/i.test(v || '')); }

function classifyPackStatus(statusText) {
  const s = (statusText || '').trim();
  if (/^signed$/i.test(s)) return 'Signed';
  if (/not\s*qualified|reject|declin|not a case|no case|dead|bad lead/i.test(s)) return 'Rejected';
  return 'Reviewing';
}

function emailFromNote(note) {
  const m = /email:\s*([^\s,|;]+@[^\s,|;]+)/i.exec(note || '');
  return m ? m[1].toLowerCase() : '';
}

function movedDestinationId(note) {
  const text = note || '';
  const asId = /moved\s+to\b[^|\n]*?\bas\s+(P\d+-\d+)/i.exec(text);
  if (asId) return asId[1].toUpperCase();
  const paren = /moved\s+to\b[^|\n]*?\((P\d+-\d+)\)/i.exec(text);
  return paren ? paren[1].toUpperCase() : '';
}

function noteSaysDuplicate(note) { return /duplicate/i.test(note || ''); }
function withoutDuplicateLeads(leads) {
  const seenEmail = new Set();
  const seenPhone = new Set();
  const kept = [];
  for (const l of leads) {
    const phone = phone10(l.phone);
    const emailRepeat = !!(l.email && seenEmail.has(l.email));
    const phoneRepeat = !!(phone && seenPhone.has(phone));
    if (noteSaysDuplicate(l.note) || noteSaysDuplicate(l.statusText) || emailRepeat || phoneRepeat) continue;
    if (l.email) seenEmail.add(l.email);
    if (phone) seenPhone.add(phone);
    kept.push(l);
  }
  return kept;
}

function dedupePackLeads(leads) {
  const ids = new Set((leads || []).map((l) => String(l.leadId || '').toUpperCase()).filter(Boolean));
  const withoutMoved = (leads || []).filter((l) => {
    const dest = movedDestinationId(l.note);
    return !(dest && ids.has(dest));
  });
  return withoutDuplicateLeads(withoutMoved);
}

function findPackHeader(rows) {
  for (let i = 0; i < (rows || []).length; i++) {
    const cells = rows[i].map((c) => String(c || '').trim().toLowerCase());
    if (cells[0] === 'lead id' && cells.includes('date received') && cells.includes('name') && cells.includes('status')) return i;
  }
  return -1;
}

function parsePackRows(rows, meta) {
  const headerAt = findPackHeader(rows);
  if (headerAt < 0) return [];
  const headers = rows[headerAt].map((h) => String(h || '').trim());
  const col = (name) => headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  const iId = col('Lead ID');
  const iDate = col('Date received');
  const iName = col('Name');
  const iPhone = col('Phone');
  const iState = col('State');
  const iCase = col('Case type');
  const iStatus = col('Status');
  const iNote = col('Notes');
  const pack = (meta && (meta.name || meta.pack)) || '';
  const gid = (meta && meta.gid) || '';
  return rows.slice(headerAt + 1).map((r) => {
    const leadId = String((r && r[iId]) || '').trim();
    const statusText = String((r && r[iStatus]) || '').trim();
    const note = String((r && r[iNote]) || '').trim();
    const name = String((r && r[iName]) || '').trim();
    return {
      leadId,
      pack,
      gid,
      name,
      email: emailFromNote(note),
      phone: String((r && r[iPhone]) || '').trim(),
      state: iState >= 0 ? String((r && r[iState]) || '').trim() : '',
      caseType: iCase >= 0 ? String((r && r[iCase]) || '').trim() : '',
      createdDate: toISODate(r && r[iDate]),
      statusText,
      status: classifyPackStatus(statusText),
      note,
      test: isTest(note, statusText, name, leadId),
    };
  }).filter((l) => /^P\d+-\d+$/i.test(l.leadId) && l.createdDate && (l.name || l.email || l.phone));
}

function parsePackCsv(csv, meta) {
  return parsePackRows(parseCSVRows(csv), meta);
}

function packOrder(tab) {
  const n = packConfig.henningsenPackNumber(tab && tab.name);
  return n == null ? 999 : n;
}

function isHenningsenCampaign(row) {
  if (!row) return false;
  const id = String(row.campaignId || '').trim();
  const name = String(row.campaignName || '').trim();
  return id === CAMPAIGN_ID || name === CAMPAIGN_NAME;
}

// Own-campaign spend: keep one daily total for this campaign from the launch
// date. Older Georgia campaigns stay out, even when the name contains GA.
function spendFromRows(rows) {
  const byDate = new Map();
  let campaignName = CAMPAIGN_NAME;
  for (const r of rows || []) {
    if (r.platform && r.platform !== 'GOOGLE') continue;
    if (!isHenningsenCampaign(r)) continue;
    if (!r.date || r.date < START_DATE) continue;
    if (r.campaignName) campaignName = r.campaignName;
    byDate.set(r.date, (byDate.get(r.date) || 0) + (r.spend || 0));
  }
  return {
    campaignName,
    spendDaily: [...byDate.entries()]
      .map(([date, spend]) => ({ date, spend: Math.round(spend * 100) / 100, campaignId: CAMPAIGN_ID, campaignName }))
      .sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
}

function updateGoogleSpend(rows) {
  const next = spendFromRows(rows);
  cache.spendDaily = next.spendDaily;
  cache.campaignName = next.campaignName;
  if (cache.leads.length) cache.updatedAt = Date.now();
}

function assignPackInvoices(leads) {
  return (leads || []).map((l) => {
    const n = packConfig.henningsenPackNumber(l.pack);
    return Object.assign({}, l, { invoice: n >= 1 ? n : null, invoiceKind: n >= 1 ? 'pack' : null });
  });
}

function inRange(date, range) {
  if (!date) return !(range && (range.start || range.end));
  if (range && range.start && date < range.start) return false;
  if (range && range.end && date > range.end) return false;
  return true;
}

// Spend for a view. All time and a date range take every matching campaign day
// in that window, including a day with spend and no lead. An invoice pick splits
// a shared day by that invoice's share of leads, and a spend day with no leads
// stays with the invoice whose dates cover it.
function campaignSpend(leads, spendDaily, range) {
  const days = spendDaily || cache.spendDaily;
  const source = (leads && leads.length) ? leads : cache.leads;
  const view = range && (range.invoice >= 1 ? range.invoice : null);
  const invoices = packConfig.henningsenInvoiceSummary(source);
  const counts = packConfig.invoiceLeadCounts(invoices.map((inv) => ({
    invoiceNumber: inv.number,
    leads: source.filter((l) => l.invoice === inv.number),
  })));
  const lastInvoice = invoices.length ? invoices[invoices.length - 1].number : null;
  const ranges = invoices.map((inv) => ({
    invoiceNumber: inv.number,
    start: inv.start,
    end: inv.number === lastInvoice ? '9999-12-31' : (inv.end || '9999-12-31'),
  }));
  const out = [];
  let total = 0;
  for (const row of days || []) {
    if (!inRange(row.date, range) && !view) continue;
    if (view) {
      const share = packConfig.invoiceSpendShare(row.date, view, counts, ranges);
      if (!share) continue;
      const spend = Math.round(row.spend * share * 100) / 100;
      out.push({ date: row.date, spend, campaignId: row.campaignId, campaignName: row.campaignName });
      total += spend;
      continue;
    }
    out.push(row);
    total += row.spend || 0;
  }
  return { days: out, total: Math.round(total * 100) / 100 };
}

async function discoverPackTabs() {
  if (packTabCache && Date.now() - packTabCache.at < PACK_TAB_TTL_MS) return packTabCache.tabs;
  const meta = await getJson('https://sheets.googleapis.com/v4/spreadsheets/' + PACK_DOC_ID + '?fields=' + encodeURIComponent('sheets.properties'));
  const tabs = [];
  for (const sheet of meta.sheets || []) {
    const props = (sheet && sheet.properties) || {};
    const name = String(props.title || '');
    if (/^Pack\s+\d+/i.test(name)) tabs.push({ gid: String(props.sheetId), name });
  }
  if (!tabs.length) throw new Error('no pack tabs in the workbook');
  packTabCache = { at: Date.now(), tabs };
  return tabs;
}

async function packTabs() {
  const byGid = new Map(KNOWN_PACKS.map((t) => [t.gid, { gid: t.gid, name: t.name }]));
  try {
    for (const t of await discoverPackTabs()) byGid.set(t.gid, t);
  } catch (err) {
    console.warn(`[${new Date().toISOString()}] Henningsen pack tab list failed (${err.message}) — using the known packs`);
  }
  return [...byGid.values()].sort((a, b) => packOrder(a) - packOrder(b) || String(a.name).localeCompare(String(b.name)));
}

async function readPackValues(tab) {
  const range = "'" + String(tab.name).replace(/'/g, "''") + "'!A:I";
  const json = await getJson(
    'https://sheets.googleapis.com/v4/spreadsheets/' + PACK_DOC_ID + '/values/' + encodeURIComponent(range) + '?valueRenderOption=FORMATTED_VALUE'
  );
  return json.values || [];
}

async function pollAll() {
  try {
    if (!oauthConfigured()) {
      cache.lastError = 'OAuth is not configured for the private Henningsen pack tracker';
      console.warn(`[${new Date().toISOString()}] Henningsen pack tracker needs OAUTH_CLIENT_ID / SECRET / REFRESH_TOKEN`);
      return;
    }
    const tabs = await packTabs();
    const known = new Set(KNOWN_PACKS.map((t) => t.gid));
    const packResults = await Promise.all(tabs.map(async (tab) => {
      try { return { tab, rows: await readPackValues(tab) }; }
      catch (err) { return { tab, err }; }
    }));
    const allRows = [];
    for (const item of packResults) {
      const ok = item.rows && findPackHeader(item.rows) >= 0;
      if (!ok) {
        const why = item.err ? item.err.message : 'header not found';
        console.warn(`[${new Date().toISOString()}] Henningsen ${item.tab.name} (${item.tab.gid}) looks broken (${why})`);
        if (known.has(item.tab.gid)) return;
        continue;
      }
      allRows.push(...parsePackRows(item.rows, item.tab));
    }
    const leads = assignPackInvoices(dedupePackLeads(allRows.filter((l) => !l.test)));
    if (!leads.length) {
      console.warn(`[${new Date().toISOString()}] Henningsen pack tracker had no leads — keeping last known-good`);
      return;
    }
    cache.leads = leads;
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = err.message;
    console.error('Henningsen poll error:', err.message);
  }
}

function getData() {
  return {
    leads: cache.leads,
    invoices: packConfig.henningsenInvoiceSummary(cache.leads),
    spendDaily: cache.spendDaily,
    campaign: { campaignId: CAMPAIGN_ID, name: cache.campaignName, landingPage: LANDING_PAGE, startDate: START_DATE },
    updatedAt: cache.updatedAt,
    lastError: cache.lastError,
  };
}

module.exports = {
  pollAll: require('./poll-schedule').singleFlight(pollAll),
  updateGoogleSpend, getData, spendFromRows, campaignSpend,
  parsePackCsv, parsePackRows, findPackHeader, dedupePackLeads, classifyPackStatus,
  assignPackInvoices, isHenningsenCampaign, KNOWN_PACKS, PACK_DOC_ID,
  CAMPAIGN_ID, CAMPAIGN_NAME, START_DATE, LANDING_PAGE,
};
