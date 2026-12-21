// Ruy Mireles Law Firm — a PPL client like Bryan. Neither runs campaigns of their own: their leads
// come out of the same shared Texas campaigns that Walker runs, and Walker's PPL delivery log
// ("Walker PPL" tab) records every lead those campaigns produce for all three buyers (Walker,
// Bryan and Ruy). Ruy's ad spend is his share of that: each day's campaign spend ÷ every lead the
// campaign produced that day (all three buyers) × the leads that went to Ruy that day — the same
// split bryan.js uses.
//
// Ruy's own sheet: Date, Name, Email, Phone, Lead Status, Notes. Rows marked TEST (in Notes, Lead
// Status or the name) are test submissions and aren't counted anywhere.
//
// Invoice membership comes from the Ruy Mireles Lead Pack Tracker (Pack 01, Pack 02,
// and any later Pack tab). shared/pack-config.js turns those tabs into invoices:
// Pack 01 is the 1st Invoice, Pack 02 is the 2nd, and a new invoice opens after 7
// signed cases or when the next pack tab is added. Leads with no tracker row keep
// the Dec 8 cutoff inside pack-config until a tracker read succeeds.
const { pickOrigin } = require('./origin-match');
const { csvUrl, fetchText, parseCSV, parseCSVRows, toISODate, phone10 } = require('./csv-utils');
const packConfig = require('./shared/pack-config');

const CRM_DOC_ID = '10Krjcmnp9WBqxWneEoGHdsl974t6pKyXuspd56unQ0U';
const CRM_GID = '0';
const PACK_DOC_ID = packConfig.ruy.trackerDocId;

const WALKER_DOC_ID = '1gjJLZH8O_xZ7AlIX0UXWMazZxF-qsk8aK-yYvwm_hJw';
const WALKER_GID = '1067474187';

// Google Ads export with ad names, keyed by the same Ad ID the Walker log's UTM Term carries.
const AD_NAMES_DOC_ID = '1u0jJNfvnWZQsBaC6lmn0vhabtNuwI1yS0WchV2WYnAs';

let cache = {
  leads: [], walkerLeadsDaily: [], spendDaily: [],
  campaignNames: new Map(), adNames: new Map(), usedCampaignIds: new Set(), testKeys: new Set(),
  packMembers: null, updatedAt: null, lastError: null,
};

function normName(v) { return String(v || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim(); }
const isTest = (...vals) => vals.some((v) => /\btest\b/i.test(v || ''));

// "Lead Status" is a dropdown: Rejected, Chase, Client, or blank. Client is a signed case.
// Notes use the same wording as Bryan: "signed" or "retained" (any case). "SENT RETAINER"
// is a retainer sent, not a signature. "not retained", "DROPPED", and "trying to" do not count.
function noteIsSigned(note) {
  const n = note || '';
  if (/\bdropped\b/i.test(n)) return false;
  if (/\bnot\s+retained\b/i.test(n)) return false;
  if (/trying to/i.test(n)) return false;
  return /\bsigned\b/i.test(n) || /\bretained\b/i.test(n);
}
function classifyStatus(statusText, note) {
  const s = (statusText || '').trim();
  if (/^client$/i.test(s)) return 'Signed';
  // A Rejected dropdown value stays rejected even when the note mentions signing someone up.
  if (/reject|declin|not a case|no case|dead|bad lead/i.test(s)) return 'Rejected';
  if (noteIsSigned(note)) return 'Signed';
  if (/\bsign/i.test(s) && !/not signed|trying to/i.test(s)) return 'Signed';
  return 'Reviewing';
}

// Same rule as Bryan: a "duplicate" note is dropped, and so is a later row with the same
// email or phone. The noted duplicate does not become the kept row.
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

function parseLeads(csv) {
  return parseCSV(csv)
    .map((r) => {
      const statusText = (r['Lead Status'] || '').trim();
      const note = (r['Notes'] || '').trim();
      return {
        name: (r['Name'] || '').trim(),
        email: (r['Email'] || '').trim().toLowerCase(),
        phone: (r['Phone'] || '').trim(),
        createdDate: toISODate(r['Date']),
        statusText,
        status: classifyStatus(statusText, note),
        note,
        test: isTest(note, statusText, r['Name']),
      };
    })
    .filter((l) => l.createdDate && (l.name || l.email));
}

function parseWalkerLog(csv) {
  return parseCSV(csv)
    .map((r) => ({
      date: toISODate(r['Date']),
      name: normName(r['Name']),
      email: (r['Email'] || '').trim().toLowerCase(),
      phone: phone10(r['Phone']),
      source: (r['Contact Source'] || '').trim(),
      campaignId: (r['UTM Campaign'] || '').trim(),
      adId: (r['UTM Term'] || '').trim(),
      qualified: /^qualified$/i.test((r['Qualified'] || r['Formulated Status'] || '').trim()),
      // Test submissions in Walker's log don't count toward the shared campaign's lead total either.
      test: isTest(r['Name'], r['Email']),
    }))
    .filter((r) => r.date && r.name);
}

// Where a lead came from in Walker's log: the row for that exact submission — email, phone or
// name within 3 days of Ruy's date, same-day first, never a same-name row whose phone says it's
// someone else (see origin-match.js).
function findOrigin(lead, walkerLog) {
  const w = pickOrigin(lead, walkerLog, { maxDays: 3 });
  if (!w) return null;
  return { campaignId: w.campaignId, campaignName: cache.campaignNames.get(w.campaignId) || '', adId: w.adId, adName: cache.adNames.get(w.adId) || '', contactSource: w.source, walkerDate: w.date };
}

// Called by the main server's poll with its per-day-per-ad Google rows, filtered to whichever
// campaigns Ruy's leads have been traced to.
function updateGoogleSpend(rows) {
  const names = new Map();
  for (const r of rows) if (r.campaignId && r.campaignName) names.set(String(r.campaignId), r.campaignName);
  cache.campaignNames = names;
  for (const l of cache.leads) if (l.origin && l.origin.campaignId) l.origin.campaignName = names.get(l.origin.campaignId) || l.origin.campaignName;
  const ids = cache.usedCampaignIds;
  const byKey = new Map();
  for (const r of rows) {
    if (r.platform !== 'GOOGLE' || !ids.has(String(r.campaignId))) continue;
    const key = r.campaignId + '|' + r.date;
    const cur = byKey.get(key) || { campaignId: String(r.campaignId), date: r.date, spend: 0 };
    cur.spend += r.spend;
    byKey.set(key, cur);
  }
  cache.spendDaily = [...byKey.values()].map((r) => ({ ...r, spend: Math.round(r.spend * 100) / 100 }));
  cache.updatedAt = Date.now();
}

// How many of this client's leads were matched to each shared-campaign day (by the Walker log
// row's own date, the same day the campaign's lead total is counted on).
function matchedCounts(leads) {
  const m = new Map();
  for (const l of leads) {
    const o = l.origin;
    if (!o || !o.campaignId || !o.walkerDate) continue;
    const key = o.campaignId + '|' + o.walkerDate;
    m.set(key, (m.get(key) || 0) + 1);
  }
  return m;
}

function emailFromNote(note) {
  const m = /email:\s*([^|\s,;]+)/i.exec(note || '');
  if (!m) return '';
  return m[1].toLowerCase().replace(/^<|>$/g, '').replace(/[),.;]+$/g, '');
}

// Pack tabs start with a banner. The lead table is the row whose first cell is "Lead ID".
function parsePackSheet(title, csvText) {
  const n = packConfig.ruyPackNumber(title);
  const rows = parseCSVRows(csvText || '');
  const headerAt = rows.findIndex((r) => String(r[0] || '').trim() === 'Lead ID');
  if (n == null || headerAt < 0) return { n, title, leads: [] };
  const header = rows[headerAt].map((h) => String(h || '').trim());
  const leads = [];
  for (const r of rows.slice(headerAt + 1)) {
    const obj = {};
    header.forEach((h, i) => { if (h) obj[h] = String(r[i] || '').trim(); });
    const leadId = obj['Lead ID'] || '';
    if (!/^P\d+-\d+$/i.test(leadId)) continue;
    const note = obj.Notes || '';
    if (packConfig.ruyMovedAway(note)) continue;
    leads.push({
      leadId,
      createdDate: toISODate(obj['Date received']),
      name: obj.Name || '',
      email: emailFromNote(note),
      phone: obj.Phone || '',
      status: obj.Status || '',
      signed: /^signed$/i.test(obj.Status || ''),
      note,
    });
  }
  return { n, title, leads };
}

function packTabsFromTitles(titles) {
  const tabs = [];
  const seen = new Set();
  for (const [gid, title] of titles || []) {
    if (packConfig.ruyPackNumber(title) == null || seen.has(String(gid))) continue;
    seen.add(String(gid));
    tabs.push({ gid: String(gid), title: String(title) });
  }
  tabs.sort((a, b) => packConfig.ruyPackNumber(a.title) - packConfig.ruyPackNumber(b.title));
  return tabs;
}

// htmlview lists every tab, including a Pack 03 that does not exist yet. The
// fallback gids cover Pack 01 and Pack 02 when that page cannot be read.
async function discoverPackTabs() {
  try {
    const html = await fetchText('https://docs.google.com/spreadsheets/d/' + PACK_DOC_ID + '/htmlview');
    const titles = [];
    const re = /items\.push\(\{name: "([^"]+)", pageUrl:[^}]*gid=(\d+)/g;
    let m;
    while ((m = re.exec(html))) titles.push([m[2], m[1]]);
    const tabs = packTabsFromTitles(titles);
    if (tabs.length) return tabs;
    throw new Error('no pack tabs in the workbook page');
  } catch (err) {
    console.warn(`[${new Date().toISOString()}] Ruy pack tabs could not be listed (${err.message}) — using Pack 01 and Pack 02`);
    return packConfig.ruy.fallbackPackTabs.map((t) => ({ gid: t.gid, title: t.title }));
  }
}

async function loadPackMembers() {
  const tabs = await discoverPackTabs();
  const sheets = await Promise.all(tabs.map(async (tab) => {
    const csv = await fetchText(csvUrl(tab.gid, PACK_DOC_ID));
    if (!csv || /^\uFEFF?\s*</.test(csv)) throw new Error(tab.title + ' was not a CSV');
    return parsePackSheet(tab.title, csv);
  }));
  const packs = sheets.filter((p) => p.n >= 1 && p.leads.length);
  if (!packs.some((p) => p.n === 1) || !packs.some((p) => p.n === 2)) {
    throw new Error('Pack 01 and Pack 02 are both required');
  }
  return packConfig.ruyMembersFromInvoices(packConfig.ruyInvoicesFromPacks(packs));
}

async function pollAll() {
  try {
    const [crmCsv, walkerCsv, adNamesCsv] = await Promise.all([
      fetchText(csvUrl(CRM_GID, CRM_DOC_ID)),
      fetchText(csvUrl(WALKER_GID, WALKER_DOC_ID)),
      fetchText(csvUrl('0', AD_NAMES_DOC_ID)).catch(() => null),
    ]);
    if (adNamesCsv) {
      const adNames = new Map();
      for (const r of parseCSV(adNamesCsv)) { const id = (r['Ad ID'] || '').trim(); if (id && r['Ad Name']) adNames.set(id, r['Ad Name']); }
      cache.adNames = adNames;
    }
    // A brand-new client sheet legitimately has only a few rows, so only a non-CSV response
    // (sharing turned off → an HTML login page) is treated as broken.
    if (!/^\s*Date,/i.test(crmCsv)) { console.warn(`[${new Date().toISOString()}] Ruy sheet looks broken — keeping last known-good`); return; }
    const allRows = parseLeads(crmCsv);
    const leads = withoutDuplicateLeads(allRows.filter((l) => !l.test));
    const walkerLog = parseWalkerLog(walkerCsv);
    // A test marked only in Ruy's sheet (Walker's log has no such flag) is dropped from the
    // shared campaign's lead count too, so it doesn't dilute the CPL.
    const testKeys = new Set();
    for (const t of allRows.filter((l) => l.test)) {
      const tPhone = phone10(t.phone);
      if (t.email) testKeys.add(t.createdDate + '|' + t.email);
      if (tPhone) testKeys.add(t.createdDate + '|' + tPhone);
      for (const w of walkerLog) {
        if (w.date !== t.createdDate) continue;
        if ((t.email && w.email === t.email) || (tPhone && w.phone === tPhone)) w.test = true;
      }
    }
    if (walkerLog.length < 1000) { console.warn(`[${new Date().toISOString()}] Walker PPL log looks broken (${walkerLog.length} rows) — keeping last known-good`); return; }

    const usedCampaignIds = new Set();
    const withOrigin = leads.map((l) => {
      const origin = findOrigin(l, walkerLog);
      if (origin && origin.campaignId) usedCampaignIds.add(origin.campaignId);
      return { ...l, origin };
    });

    // Every lead the shared campaigns produced that day, for any buyer — the CPL denominator.
    const leadsByDay = new Map();
    for (const w of walkerLog) {
      if (w.test || !usedCampaignIds.has(w.campaignId)) continue;
      const key = w.campaignId + '|' + w.date;
      const cur = leadsByDay.get(key) || { campaignId: w.campaignId, date: w.date, leads: 0, qualified: 0 };
      cur.leads++;
      if (w.qualified) cur.qualified++;
      leadsByDay.set(key, cur);
    }

    try {
      cache.packMembers = await loadPackMembers();
    } catch (err) {
      console.warn(`[${new Date().toISOString()}] Ruy pack tracker (${err.message}) — keeping the last invoice tags`);
    }
    cache.leads = cache.packMembers ? packConfig.ruyApplyInvoices(withOrigin, cache.packMembers) : withOrigin;
    cache.walkerLeadsDaily = [...leadsByDay.values()];
    cache.usedCampaignIds = usedCampaignIds;
    cache.testKeys = testKeys;
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = err.message;
    console.error('Ruy poll error:', err.message);
  }
}

function getMatchedCounts() { return matchedCounts(cache.leads); }

function getData() {
  const campaigns = [...cache.usedCampaignIds].map((id) => ({ campaignId: id, name: cache.campaignNames.get(id) || id }));
  // The shared campaign's daily lead total comes from Walker's PPL log, which logs every lead the
  // shared Texas campaigns produce no matter which buyer it went to — Bryan's and Ruy's leads are
  // rows in that log too (matched one-to-one above), so they're already inside the total and
  // adding their sheets on top would double-count them. The split per buyer is attached so the
  // dashboard can show it: Walker = total − Bryan − Ruy.
  const bryanCounts = require('./bryan').getMatchedCounts();
  const ruyCounts = require('./ruy').getMatchedCounts();
  const leadsDaily = cache.walkerLeadsDaily.map((d) => {
    const key = d.campaignId + '|' + d.date;
    const bryan = bryanCounts.get(key) || 0, ruy = ruyCounts.get(key) || 0;
    return { ...d, bryan, ruy, walker: Math.max(0, d.leads - bryan - ruy) };
  });
  return {
    leads: cache.leads,
    invoices: packConfig.ruyInvoiceSummary(cache.leads),
    walker: { campaigns, leadsDaily, spendDaily: cache.spendDaily },
    updatedAt: cache.updatedAt, lastError: cache.lastError,
  };
}

// Test rows from Ruy's sheet (date|email and date|phone10), so Bryan's dashboard can leave them
// out of the shared campaign's daily lead count too.
function getTestKeys() { return cache.testKeys; }

module.exports = {
  pollAll: require('./poll-schedule').singleFlight(pollAll), updateGoogleSpend, getData, getMatchedCounts, getTestKeys,
  parsePackSheet, packTabsFromTitles, emailFromNote,
};
