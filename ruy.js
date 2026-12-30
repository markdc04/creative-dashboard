// Ruy Mireles Law Firm — a PPL client like Bryan. Neither runs campaigns of their own: their leads
// come out of the same shared Texas campaigns that Walker runs, and Walker's PPL delivery log
// ("Walker PPL" tab) records every lead those campaigns produce for all three buyers (Walker,
// Bryan and Ruy). Ruy's ad spend is his share of that day's campaign, counted on the day the
// lead was received (Date received in the pack tracker), not on a different day the form happened
// to be logged. A day with campaign spend but no lead received that day is not charged.
//
// Leads are read from "Ruy Mireles – Client Lead Pack Tracker (Loudr)". Every tab named
// "Pack NN …" is loaded (Pack 01 and Pack 02 today; a later pack is picked up from the workbook).
// Each pack tab has a banner in rows 1–4 and the column header on row 5:
//   Lead ID, Date received, Name, Phone, State, Case type, Status, Last contact, Notes
// Status is the dropdown (New / Contacted / Qualified / Signed / Not qualified). Signed cases
// follow that column. Notes are not a second status. Email, when the row has one, is in Notes
// ("Email: name@host"). A lead moved between packs (P01-039 → P02-045) is kept once, on the
// destination row, so the same person is not counted twice on the same date.
//
// shared/pack-config.js turns those packs into invoices: Pack 01 is the 1st Invoice,
// Pack 02 plus Santiago Saiz (P03-002) is the locked 2nd Invoice, and Pack 03 is
// the open 3rd Invoice. Leads that have no pack tag keep the Dec 8 cutoff.
const { pickOrigin } = require('./origin-match');
const { csvUrl, fetchText, parseCSV, parseCSVRows, toISODate, phone10 } = require('./csv-utils');
const packConfig = require('./shared/pack-config');
const { fetchWalkerPplLog, ORIGINAL_DOC_ID: WALKER_DOC_ID, ORIGINAL_GID: WALKER_GID } = require('./walker-ppl-log');
const { errorText } = require('./error-text');

const PACK_DOC_ID = '1v7FaR0Ej-1kS_uuEKKT7UMgKE5mwJDcIuu8Ya9cFy9I';
// Used when the public workbook page cannot be read. Discovery adds any later Pack tab.
const KNOWN_PACKS = [
  { gid: '972045308', name: 'Pack 01 - Nov16' },
  { gid: '63762675', name: 'Pack 02 - Dec11' },
];
const PACK_TAB_TTL_MS = 60 * 60 * 1000;

// Walker PPL log is read through walker-ppl-log.js (QMVA mirror, original as fallback).

// Google Ads export with ad names, keyed by the same Ad ID the Walker log's UTM Term carries.
const AD_NAMES_DOC_ID = '1u0jJNfvnWZQsBaC6lmn0vhabtNuwI1yS0WchV2WYnAs';

let cache = {
  leads: [], walkerLeadsDaily: [], spendDaily: [],
  campaignNames: new Map(), adNames: new Map(), usedCampaignIds: new Set(), testKeys: new Set(),
  updatedAt: null, lastError: null,
};
let packTabCache = null; // { at, tabs }

function normName(v) { return String(v || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim(); }
const isTest = (...vals) => vals.some((v) => /\btest\b/i.test(v || ''));

// The pack tracker's Status dropdown is the signed/rejected decision. Notes can mention
// "signed with another lawyer" on a Not qualified row, or "dropped?" on a Signed row; those
// words do not override the dropdown.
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

// "Moved to Pack 02 as P02-045" — the source row. The destination is kept.
function movedDestinationId(note) {
  const text = note || '';
  const asId = /moved\s+to\b[^|\n]*?\bas\s+(P\d+-\d+)/i.exec(text);
  if (asId) return asId[1].toUpperCase();
  const paren = /moved\s+to\b[^|\n]*?\((P\d+-\d+)\)/i.exec(text);
  return paren ? paren[1].toUpperCase() : '';
}

// Same rule as Bryan: a "duplicate" note is dropped, and so is a later row with the same
// email or phone. Call this after moved-lead sources are removed, so the destination row
// (the current status) is the one that survives a shared phone.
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

// Header sits under the pack banner (row 5 on the current tabs). Find it by name so a taller
// banner does not shift the columns.
function findPackHeader(rows) {
  for (let i = 0; i < (rows || []).length; i++) {
    const cells = rows[i].map((c) => String(c || '').trim().toLowerCase());
    if (cells[0] === 'lead id' && cells.includes('date received') && cells.includes('name') && cells.includes('status')) return i;
  }
  return -1;
}

function parsePackCsv(csv, meta) {
  const rows = parseCSVRows(csv);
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

function parseWalkerLog(csvOrRows) {
  const rows = Array.isArray(csvOrRows) ? csvOrRows : parseCSV(csvOrRows);
  return rows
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
// name within 3 days of the date received, same-day first, never a same-name row whose phone
// says it's someone else (see origin-match.js).
function findOrigin(lead, walkerLog) {
  const w = pickOrigin(lead, walkerLog, { maxDays: 3 });
  if (!w) return null;
  return { campaignId: w.campaignId, campaignName: cache.campaignNames.get(w.campaignId) || '', adId: w.adId, adName: cache.adNames.get(w.adId) || '', contactSource: w.source, walkerDate: w.date };
}

// Ad spend is attributed to Date received. matchedCounts below stays on the Walker log date,
// because that is the day the shared campaign's lead total is counted — Bryan's split reads it.
function spendDate(lead) { return (lead && lead.createdDate) || ''; }
function campaignSpend(leads, walker) {
  return require('./shared/client-math').sharedCampaignSpend(leads, walker, { dateOf: spendDate });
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

function packOrder(tab) {
  const m = /(\d+)/.exec((tab && tab.name) || '');
  return m ? Number(m[1]) : 999;
}

async function discoverPackTabs() {
  if (packTabCache && Date.now() - packTabCache.at < PACK_TAB_TTL_MS) return packTabCache.tabs;
  const html = await fetchText('https://docs.google.com/spreadsheets/d/' + PACK_DOC_ID + '/htmlview');
  const tabs = [];
  const re = /items\.push\(\{name: "((?:\\.|[^"\\])*)", pageUrl:[^}]*gid=(\d+)/g;
  let m;
  while ((m = re.exec(html))) {
    const name = m[1].replace(/\\"/g, '"');
    if (/^Pack\s+\d+/i.test(name)) tabs.push({ gid: m[2], name });
  }
  if (!tabs.length) throw new Error('no pack tabs in the workbook page');
  packTabCache = { at: Date.now(), tabs };
  return tabs;
}

async function packTabs() {
  const byGid = new Map(KNOWN_PACKS.map((t) => [t.gid, { gid: t.gid, name: t.name }]));
  try {
    for (const t of await discoverPackTabs()) byGid.set(t.gid, t);
  } catch (err) {
    console.warn(`[${new Date().toISOString()}] Ruy pack tab list failed (${err.message}) — using the known packs`);
  }
  return [...byGid.values()].sort((a, b) => packOrder(a) - packOrder(b) || String(a.name).localeCompare(String(b.name)));
}

// Pack 01 is the 1st Invoice. Pack 02 plus P03-002 is the locked 2nd Invoice.
// Pack 03 and later overflow tabs stay on the open signed-case invoice until it
// holds 7 signed cases. The lead list is already the tracker, so this only
// stamps invoice numbers onto those rows.
function assignPackInvoices(leads) {
  const groups = new Map();
  for (const l of leads || []) {
    const n = packConfig.ruyPackNumber(l.pack);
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
  const invoices = packConfig.ruyInvoicesFromPacks([...groups.values()]);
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

async function pollAll() {
  try {
    const tabs = await packTabs();
    const known = new Set(KNOWN_PACKS.map((t) => t.gid));
    const [packResults, walkerLogRead, adNamesCsv] = await Promise.all([
      Promise.all(tabs.map(async (tab) => {
        try { return { tab, csv: await fetchText(csvUrl(tab.gid, PACK_DOC_ID)) }; }
        catch (err) { return { tab, err }; }
      })),
      fetchWalkerPplLog(),
      fetchText(csvUrl('0', AD_NAMES_DOC_ID)).catch(() => null),
    ]);
    if (adNamesCsv) {
      const adNames = new Map();
      for (const r of parseCSV(adNamesCsv)) { const id = (r['Ad ID'] || '').trim(); if (id && r['Ad Name']) adNames.set(id, r['Ad Name']); }
      cache.adNames = adNames;
    }
    const allRows = [];
    for (const item of packResults) {
      const ok = item.csv && findPackHeader(parseCSVRows(item.csv)) >= 0;
      if (!ok) {
        const why = item.err ? item.err.message : 'header not found';
        console.warn(`[${new Date().toISOString()}] Ruy ${item.tab.name} (${item.tab.gid}) looks broken (${why})`);
        if (known.has(item.tab.gid)) return;
        continue;
      }
      allRows.push(...parsePackCsv(item.csv, item.tab));
    }
    const leads = dedupePackLeads(allRows.filter((l) => !l.test));
    if (!leads.length) { console.warn(`[${new Date().toISOString()}] Ruy pack tracker had no leads — keeping last known-good`); return; }
    const walkerLog = parseWalkerLog(walkerLogRead.rows);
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

    cache.leads = assignPackInvoices(withOrigin);
    cache.walkerLeadsDaily = [...leadsByDay.values()];
    cache.usedCampaignIds = usedCampaignIds;
    cache.testKeys = testKeys;
    cache.updatedAt = Date.now();
    cache.lastError = null;
  } catch (err) {
    cache.lastError = errorText(err);
    console.error('Ruy poll error:', errorText(err));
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
  pollAll: require('./poll-schedule').singleFlight(pollAll),
  updateGoogleSpend, getData, getMatchedCounts, getTestKeys,
  parsePackCsv, findPackHeader, dedupePackLeads, classifyPackStatus,
  campaignSpend, spendDate, assignPackInvoices, KNOWN_PACKS, PACK_DOC_ID,
};
