// J Fine Law Group (PA) — signed-case client. Leads come from the private
// "J Fine Law – Client Lead Pack Tracker (Loudr)" workbook. The sheet is private,
// so tabs and rows are read with the dashboard OAuth
// credential (OAUTH_CLIENT_ID / SECRET / REFRESH_TOKEN), same as KM's private
// leads sheet. Every tab named "Pack NN …" is loaded; Pack 01 is the fallback.
//
// Pack columns: Lead ID, Date received, Name, Phone, State, Case type, Status,
// Last contact, Notes. Status Signed or Client counts as a signed case.
// Test rows (Jade TEST, Joyboy Medialoudr), blank rows, and moved-lead source
// rows are dropped. There is no lead cap: leads keep counting until 6 signed
// cases, then a new invoice opens.
//
// Ad spend is J Fine's share of the shared PA campaign
// "W2 PA - General (including KM) - 04 15 26" (Campaign ID 23755558220),
// charged on Date received: day's PA spend ÷ (KM leads + J Fine real leads +
// PA overflow leads) × J Fine leads. Test rows stay out of that count. A day
// with spend and 0 J Fine leads charges J Fine $0. Overflow spend stays with
// Walker PPL.
const https = require('https');
const { parseCSVRows, toISODate, phone10 } = require('./csv-utils');
const packConfig = require('./shared/pack-config');
const math = require('./shared/client-math');

const PACK_DOC_ID = packConfig.jfine.trackerDocId;
const KNOWN_PACKS = packConfig.jfine.fallbackPackTabs.map((t) => ({ gid: t.gid, name: t.title }));
const PACK_TAB_TTL_MS = 60 * 60 * 1000;
const PA_CAMPAIGN_ID = math.PA_SHARED_CAMPAIGN_ID;
const PA_CAMPAIGN_NAME = math.PA_SHARED_CAMPAIGN_NAME;

let cache = {
  leads: [], spendDaily: [],
  updatedAt: null, lastError: null,
};
let packTabCache = null;

function isTest(...vals) {
  return vals.some((v) => /\btest\b/i.test(v || '') || /medialoudr/i.test(v || '') || /\bjoyboy\b/i.test(v || ''));
}

function classifyPackStatus(statusText) {
  const s = (statusText || '').trim();
  if (/^signed$/i.test(s) || /^client$/i.test(s)) return 'Signed';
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

function spendDate(lead) { return (lead && lead.createdDate) || ''; }

function kmLeadsDaily() {
  try { return require('./km').getData().leadsDaily || []; }
  catch (err) { return []; }
}

function overflowLeadsByDate() {
  try { return require('./pa-overflow').getLeadsByDate(); }
  catch (err) { return new Map(); }
}

function combinedLeadsDaily(jfineLeads) {
  const byDate = new Map();
  for (const r of kmLeadsDaily()) {
    if (r && r.date) byDate.set(r.date, (byDate.get(r.date) || 0) + (r.leads || 0));
  }
  for (const l of jfineLeads || []) {
    if (!l.createdDate) continue;
    byDate.set(l.createdDate, (byDate.get(l.createdDate) || 0) + 1);
  }
  for (const [date, n] of overflowLeadsByDate()) {
    if (!date) continue;
    byDate.set(date, (byDate.get(date) || 0) + (n || 0));
  }
  return [...byDate.entries()].map(([date, leads]) => ({ campaignId: PA_CAMPAIGN_ID, date, leads, jfine: 0, km: 0 }));
}

function campaignSpend(leads, walker) {
  const payload = walker || getWalker();
  return math.sharedCampaignSpend(leads, payload, { dateOf: spendDate });
}

function getWalker() {
  const leadsDaily = combinedLeadsDaily(cache.leads);
  const kmByDate = new Map(kmLeadsDaily().map((r) => [r.date, r.leads || 0]));
  const jfByDate = leadsByDate(cache.leads);
  const ovByDate = overflowLeadsByDate();
  for (const row of leadsDaily) {
    row.km = kmByDate.get(row.date) || 0;
    row.jfine = jfByDate.get(row.date) || 0;
    row.overflow = ovByDate.get(row.date) || 0;
  }
  return {
    campaigns: [{ campaignId: PA_CAMPAIGN_ID, name: PA_CAMPAIGN_NAME }],
    spendDaily: cache.spendDaily,
    leadsDaily,
  };
}

function leadsByDate(leads) {
  const m = new Map();
  for (const l of leads || []) {
    if (!l.createdDate) continue;
    m.set(l.createdDate, (m.get(l.createdDate) || 0) + 1);
  }
  return m;
}

function stampOrigin(leads) {
  return (leads || []).map((l) => Object.assign({}, l, {
    origin: {
      campaignId: PA_CAMPAIGN_ID,
      campaignName: PA_CAMPAIGN_NAME,
      walkerDate: l.createdDate,
      adId: '',
      adName: '',
      contactSource: 'PA shared campaign',
    },
  }));
}

function assignPackInvoices(leads) {
  const groups = new Map();
  for (const l of leads || []) {
    const n = packConfig.jfinePackNumber(l.pack);
    if (!(n >= 1)) continue;
    if (!groups.has(n)) groups.set(n, { n, title: l.pack, leads: [] });
    groups.get(n).leads.push({
      leadId: l.leadId,
      createdDate: l.createdDate,
      name: l.name,
      email: l.email,
      phone: l.phone,
      note: l.note,
      signed: l.status === 'Signed',
    });
  }
  const invoices = packConfig.jfineInvoicesFromPacks([...groups.values()]);
  const byId = new Map();
  for (const inv of invoices) {
    for (const row of inv.leads || []) byId.set(String(row.leadId).toUpperCase(), row);
  }
  return (leads || []).map((l) => {
    const hit = byId.get(String(l.leadId || '').toUpperCase());
    if (!hit) return Object.assign({}, l, { invoice: null, invoiceKind: null });
    return Object.assign({}, l, { invoice: hit.invoice, invoiceKind: hit.kind });
  });
}

function updateGoogleSpend(rows) {
  const byDate = new Map();
  for (const r of rows || []) {
    if (r.platform !== 'GOOGLE') continue;
    const id = String(r.campaignId || '');
    const name = r.campaignName || '';
    if (id !== PA_CAMPAIGN_ID && name !== PA_CAMPAIGN_NAME) continue;
    if (!r.date) continue;
    byDate.set(r.date, (byDate.get(r.date) || 0) + (r.spend || 0));
  }
  cache.spendDaily = [...byDate.entries()]
    .map(([date, spend]) => ({ campaignId: PA_CAMPAIGN_ID, date, spend: Math.round(spend * 100) / 100 }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (cache.updatedAt) cache.updatedAt = Date.now();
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

function packOrder(tab) {
  const m = /(\d+)/.exec((tab && tab.name) || '');
  return m ? Number(m[1]) : 999;
}

async function discoverPackTabs() {
  if (packTabCache && Date.now() - packTabCache.at < PACK_TAB_TTL_MS) return packTabCache.tabs;
  const meta = await getJson('https://sheets.googleapis.com/v4/spreadsheets/' + PACK_DOC_ID + '?fields=' + encodeURIComponent('sheets.properties'));
  const tabs = [];
  for (const s of meta.sheets || []) {
    const props = (s && s.properties) || {};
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
    console.warn(`[${new Date().toISOString()}] J Fine pack tab list failed (${err.message}) — using the known packs`);
  }
  return [...byGid.values()].sort((a, b) => packOrder(a) - packOrder(b) || String(a.name).localeCompare(String(b.name)));
}

function sheetRange(title) {
  return "'" + String(title || '').replace(/'/g, "''") + "'!A:I";
}

async function fetchPackValues(tab) {
  const range = sheetRange(tab.name);
  const json = await getJson(
    'https://sheets.googleapis.com/v4/spreadsheets/' + PACK_DOC_ID + '/values/' + encodeURIComponent(range) + '?valueRenderOption=FORMATTED_VALUE'
  );
  return json.values || [];
}

async function pollAll() {
  try {
    if (!process.env.OAUTH_REFRESH_TOKEN) {
      cache.lastError = 'no oauth';
      console.warn(`[${new Date().toISOString()}] J Fine pack tracker needs OAuth — sheet is private`);
      return;
    }
    const tabs = await packTabs();
    const known = new Set(KNOWN_PACKS.map((t) => t.gid));
    const packResults = await Promise.all(tabs.map(async (tab) => {
      try { return { tab, rows: await fetchPackValues(tab) }; }
      catch (err) { return { tab, err }; }
    }));
    const allRows = [];
    let parsedAny = false;
    for (const item of packResults) {
      const ok = item.rows && findPackHeader(item.rows) >= 0;
      if (!ok) {
        const why = item.err ? item.err.message : 'header not found';
        console.warn(`[${new Date().toISOString()}] J Fine ${item.tab.name} (${item.tab.gid}) looks broken (${why})`);
        if (known.has(item.tab.gid)) return;
        continue;
      }
      parsedAny = true;
      allRows.push(...parsePackRows(item.rows, item.tab));
    }
    if (!parsedAny) {
      cache.lastError = 'pack header not found';
      return;
    }
    // Test rows are dropped. Zero real leads is a valid live state (the tracker
    // currently holds only Jade TEST), so an empty list is stored rather than
    // treated as a broken sheet.
    const leads = stampOrigin(assignPackInvoices(dedupePackLeads(allRows.filter((l) => !l.test))));
    cache.leads = leads;
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = err.message;
    console.error('J Fine poll error:', err.message);
  }
}

function getLeadsByDate() { return leadsByDate(cache.leads); }

function getData() {
  return {
    leads: cache.leads,
    invoices: packConfig.jfineInvoiceSummary(cache.leads),
    walker: getWalker(),
    updatedAt: cache.updatedAt, lastError: cache.lastError,
  };
}

module.exports = {
  pollAll: require('./poll-schedule').singleFlight(pollAll),
  updateGoogleSpend, getData, getLeadsByDate,
  parsePackCsv, parsePackRows, findPackHeader, dedupePackLeads, classifyPackStatus,
  campaignSpend, spendDate, assignPackInvoices, isTest, KNOWN_PACKS, PACK_DOC_ID,
};
