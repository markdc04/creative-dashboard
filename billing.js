// Pack, renewal, account status, and Whop payment for the overview and the
// per-client dashboards. The sheet half is filled by overview's poll. The Whop
// half is filled only when WHOP_API_KEY is set, and the key never leaves the server.
const https = require('https');
const matches = require('./whop-clients');
const ruy = require('./ruy');
const jfine = require('./jfine');
const henningsen = require('./henningsen');
const bryan = require('./bryan');
const sasooness = require('./sasooness');
const { programOfLead } = require('./sasooness-public/program');
const { exclusionOf } = require('./sasooness-public/replacements');
const packConfig = require('./shared/pack-config');
const clientDetails = require('./client-details');
const dealSheets = require('./deal-sheets');

const WHOP_TTL_MS = 10 * 60 * 1000;
let packs = [];
let accounts = [];
let sheetLoaded = false;
let whopCache = { at: 0, connected: false, members: [], memberships: [], payments: [], error: null };

function norm(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function noteSheet(packRows, summaryRows) {
  packs = packRows || [];
  accounts = summaryRows || [];
  sheetLoaded = true;
}

function dailyPace(pace) {
  const s = String(pace == null ? '' : pace).trim();
  if (!s) return null;
  if (/^[\d.,]+$/.test(s)) {
    const n = Number(s.replace(/,/g, ''));
    return isFinite(n) && n > 0 ? n : null;
  }
  const m = /(\d+(?:\.\d+)?)\s*(?:leads?)?\s*(?:\/|per)\s*day/i.exec(s);
  return m ? Number(m[1]) : null;
}

// 14 or fewer leads left, or about a week left at the pace the tracker states.
function renewalOf(pack) {
  if (!pack || pack.remaining == null || !isFinite(pack.remaining)) return { approaching: false, why: '' };
  const reasons = [];
  if (pack.remaining <= 14) reasons.push(pack.remaining + ' leads remaining');
  const rate = dailyPace(pack.pace);
  if (rate) {
    const days = pack.remaining / rate;
    if (days <= 7) reasons.push('about ' + Math.max(0, Math.round(days)) + ' days left at ' + rate + '/day');
  }
  return { approaching: reasons.length > 0, why: reasons.join('; ') };
}

function clientNeedles(client) {
  const key = client.key || '';
  const name = norm(client.name);
  const extra = {
    bryan: ['bryan', 'bryan rodriguez'],
    ruy: ['ruy', 'ruy mireles'],
    henningsen: ['henningsen', 'henningsen injury attorneys'],
    'sasooness-wa': ['sasooness wa', 'sasooness washington'],
    'sasooness-az': ['sasooness az', 'sasooness arizona'],
    km: ['km', 'km law', 'km law firm'],
    jfine: ['jfine', 'j fine', 'j fine law'],
    walker: ['walker', 'walker ppl', 'walker ca', 'walker nw'],
    b2b: ['b2b'],
  };
  return new Set([name, norm(key), ...(extra[key] || [])].filter(Boolean));
}

// A pack is a prepaid lead block. It needs a size and a delivered count. A blank
// delivered cell must not be treated as zero, or remaining comes out equal to the
// size (KM's 193). Agency rows are not packs.
function packHasNumbers(pack) {
  return !!(pack && pack.packSize != null && pack.delivered != null);
}
function packMatches(client, pack) {
  if (!packHasNumbers(pack) || client.kind !== 'PPL') return false;
  const pc = norm(pack.client);
  const state = norm(pack.state);
  const needles = clientNeedles(client);
  const nameHit = needles.has(pc) || [...needles].some((n) => n && (pc === n || pc.startsWith(n + ' ') || n.startsWith(pc + ' ')));
  if (!nameHit) return false;
  if (client.key === 'sasooness-wa') return state === 'wa' || state === 'washington' || /\bwa\b|washington/.test(pc);
  if (client.key === 'sasooness-az') return state === 'az' || state === 'arizona' || /\baz\b|arizona/.test(pc);
  if (client.state && state && state !== norm(client.state) && state !== norm(client.stateLabel)) return false;
  return true;
}

function packLine(client, pack) {
  const renewal = renewalOf(pack);
  return {
    key: client.key,
    label: pack.state ? pack.client + ' · ' + pack.state : pack.client,
    purchased: pack.packSize,
    delivered: pack.delivered,
    remaining: pack.remaining,
    pace: pack.pace || '',
    renewal: renewal.approaching,
    renewalWhy: renewal.why,
  };
}

function accountOf(client) {
  const needles = clientNeedles(client);
  const rows = accounts.filter((r) => {
    const name = norm(r.client);
    const key = norm(r.key);
    return needles.has(name) || needles.has(key);
  });
  if (!rows.length) return null;
  const paused = rows.find((r) => /paused|inactive|hidden/i.test(r.statusText || ''));
  const row = paused || rows.find((r) => !/^(green|red|orange|grey|gray)$/i.test(String(r.statusText || '').trim())) || null;
  if (!row) return null;
  const text = String(row.statusText || '').trim();
  const why = String(row.statusNote || '').trim();
  if (/paused|inactive|hidden/i.test(text)) return { state: 'paused', why: why || text };
  if (/launch|active|live/i.test(text)) return { state: 'launched', why: why || '' };
  if (/^(green|red|orange|grey|gray)$/i.test(text)) return null;
  return { state: text, why };
}

function whopGet(path) {
  const key = process.env.WHOP_API_KEY;
  return new Promise((resolve, reject) => {
    const req = https.request('https://api.whop.com/api/v1' + path, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('Whop ' + res.statusCode));
          return;
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('Whop request timed out')));
    req.end();
  });
}

async function listAll(path) {
  const out = [];
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const json = await whopGet(path + (cursor ? sep + 'after=' + encodeURIComponent(cursor) : ''));
    out.push(...(json.data || []));
    const info = json.page_info || {};
    if (!info.has_next_page || !info.end_cursor) break;
    cursor = info.end_cursor;
  }
  return out;
}

async function refreshWhop() {
  if (!process.env.WHOP_API_KEY) {
    whopCache = { at: Date.now(), connected: false, members: [], memberships: [], payments: [], error: null };
    return whopCache;
  }
  if (whopCache.connected && !whopCache.error && Date.now() - whopCache.at < WHOP_TTL_MS) return whopCache;
  try {
    const [members, memberships, payments] = await Promise.all([
      listAll('/members?first=100'),
      listAll('/memberships?first=100'),
      listAll('/payments?statuses=paid&first=100&order=paid_at'),
    ]);
    whopCache = { at: Date.now(), connected: true, members, memberships, payments, error: null };
  } catch (err) {
    whopCache = { at: Date.now(), connected: true, members: [], memberships: [], payments: [], error: err.message || 'Whop request failed' };
  }
  return whopCache;
}

function memberName(m) {
  return norm((m.user && m.user.name) || m.display_name || m.name);
}
function memberEmail(m) {
  return norm(m.email);
}

function statusLabel(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'active' || s === 'completed' || s === 'paid') return 'paid';
  if (s === 'past_due') return 'past due';
  if (s === 'canceled' || s === 'cancelled' || s === 'expired') return 'canceled';
  if (s === 'trialing') return 'trialing';
  return s || '';
}

function payAmount(p) {
  const a = p && (p.amount_charged || p.total);
  if (!a) return null;
  if (typeof a === 'object' && a.amount != null) return { amount: Number(a.amount), currency: String(a.currency || 'usd').toUpperCase() };
  if (typeof a === 'number') return { amount: a, currency: 'USD' };
  return null;
}

function whopFor(client) {
  const fromSheet = dealSheets.whopForKey(client && client.key);
  if (fromSheet) return fromSheet;
  // J Fine paid by wire, so whop_payments has no row. That is expected.
  if (client && client.key === 'jfine') {
    return { connected: true, matched: false, source: 'wire', label: 'Paid by wire · no Whop payment' };
  }
  if (!process.env.WHOP_API_KEY) {
    if (dealSheets.whopReady()) return { connected: true, matched: false, source: 'sheet', label: 'No Whop row yet' };
    return { connected: false, label: 'Whop not connected' };
  }
  if (whopCache.error) return { connected: true, label: 'Whop unavailable', error: whopCache.error };
  const cfg = (matches || []).find((m) => m.key === client.key) || {};
  const wantEmail = norm(cfg.email);
  const wantName = norm(cfg.name) || norm(client.name);
  const member = whopCache.members.find((m) => wantEmail && memberEmail(m) === wantEmail)
    || whopCache.members.find((m) => wantName && memberName(m) === wantName);
  if (!member) return { connected: true, matched: false, label: 'No Whop match' };
  const membership = whopCache.memberships.find((ms) => ms.member_id && ms.member_id === member.id)
    || whopCache.memberships.find((ms) => ms.user_id && member.user && ms.user_id === member.user.id);
  const memId = membership && membership.id;
  const payment = memId ? whopCache.payments.find((p) => (p.membership_id || (p.membership && p.membership.id)) === memId) : null;
  const money = payAmount(payment);
  const when = payment ? String(payment.paid_at || payment.created_at || '').slice(0, 10) : '';
  return {
    connected: true,
    matched: true,
    label: statusLabel(membership && membership.status) || statusLabel(member.most_recent_action) || 'paid',
    status: statusLabel(membership && membership.status) || statusLabel(member.most_recent_action) || '',
    lastPaymentDate: when || null,
    lastPaymentAmount: money ? money.amount : null,
    currency: money ? money.currency : null,
    member: memberName(member) || memberEmail(member),
  };
}

function sheetSize(client) {
  const hit = packs.find((p) => p.packSize != null && nameAndState(client, p));
  return hit ? hit.packSize : null;
}
function nameAndState(client, pack) {
  const pc = norm(pack.client);
  const state = norm(pack.state);
  const needles = clientNeedles(client);
  const nameHit = needles.has(pc) || [...needles].some((n) => n && (pc === n || pc.startsWith(n + ' ') || n.startsWith(pc + ' ')));
  if (!nameHit) return false;
  if (client.key === 'sasooness-wa') return state === 'wa' || state === 'washington' || /\bwa\b|washington/.test(pc);
  if (client.key === 'sasooness-az') return state === 'az' || state === 'arizona' || /\baz\b|arizona/.test(pc);
  if (client.state && state && state !== norm(client.state) && state !== norm(client.stateLabel)) return false;
  return true;
}
function compose(client, purchased, delivered, extra) {
  if (purchased == null || delivered == null) return [];
  const gap = purchased - delivered;
  const over = gap < 0 ? -gap : 0;
  const extraNote = extra || {};
  return [{
    key: client.key,
    label: extraNote.label || client.name,
    purchased,
    delivered,
    remaining: gap > 0 ? gap : 0,
    over,
    complete: gap <= 0,
    renewal: gap <= 14 && !extraNote.renewalNote,
    renewalNote: extraNote.renewalNote || '',
    renewalWhy: gap < 0 ? over + ' over the ' + purchased + ' paid for' : gap === 0 ? 'Pack complete' : gap + (gap === 1 ? ' lead remaining' : ' leads remaining'),
    pace: extraNote.pace || '',
    pricePerLead: extraNote.pricePerLead || null,
  }];
}
function waFlag(l) {
  const reason = String(l.subStatus || '').trim().toLowerCase();
  const outOfState = reason.includes('out of state');
  const invalidPhone = reason.includes('valid phone');
  const excluded = (outOfState || invalidPhone) && exclusionOf(l);
  return {
    outOfState: outOfState && !excluded,
    invalidPhone: invalidPhone && !excluded,
    flagged: (outOfState || invalidPhone) && !excluded,
  };
}
function waInvoices(leads) {
  const sorted = leads.filter((l) => programOfLead(l) === 'ppl' && l.createdDate >= packConfig.sasoonessWa.from)
    .sort((a, b) => String(a.createdDate).localeCompare(String(b.createdDate)));
  const chunks = packConfig.chunkSasoonessWa(sorted);
  const rows = [];
  let offset = 0;
  for (const chunk of chunks) {
    let owed = 0, outOfState = 0, invalidPhone = 0;
    for (const l of chunk.leads) {
      const f = waFlag(l);
      if (f.flagged) owed++;
      if (f.outOfState) outOfState++;
      if (f.invalidPhone) invalidPhone++;
    }
    // Leads past this invoice's capacity fill its own replacement obligation, up to
    // the number owed. Invoice 3's capacity is 66 (50 billable + 16 replacements
    // owed by invoices 1 and 2), so those leads stay in invoice 3. They are not
    // also counted as a later invoice.
    const after = sorted.length - (offset + chunk.leads.length);
    const delivered = Math.min(owed, after);
    rows.push({
      n: chunk.invoiceNumber,
      purchased: chunk.capacity,
      billableTarget: chunk.billableTarget,
      capacity: chunk.capacity,
      leads: chunk.leads.length,
      owed, delivered, still: Math.max(0, owed - delivered),
      outOfState, invalidPhone,
      open: offset + chunk.capacity >= sorted.length,
    });
    offset += chunk.capacity;
  }
  return rows;
}
function termFields(key) {
  const details = clientDetails.forKeys([key]);
  if (!details.connected) return null;
  const row = (details.clients || []).find((c) => c && c.parsed);
  return row ? row.fields : null;
}
function lineFor(client) {
  if (client.kind !== 'PPL') return [];
  if (client.key === 'ruy') {
    const data = ruy.getData();
    if (!data.updatedAt) return [];
    const terms = termFields('ruy');
    // An explicit pack size on client_details is a lead cap. Blank pack_leads,
    // price_per_lead, and cap — or no terms loaded yet — is the signed-case cycle.
    if (terms && !packConfig.isBlankPack(terms) && (terms.cap || terms.packLeads)) {
      const size = terms.cap || terms.packLeads;
      const from = packConfig.ruy.cycleStart;
      const delivered = (data.leads || []).filter((l) => l.createdDate >= from).length;
      return compose(client, size, delivered, {
        label: 'Current cycle',
        pricePerLead: terms.pricePerLead,
        renewalNote: terms.renewalNote,
      });
    }
    const line = packConfig.ruyPackLine(data.leads || []);
    if (terms && terms.renewalNote) line.renewalNote = terms.renewalNote;
    return [line];
  }
  if (client.key === 'jfine') {
    const data = jfine.getData();
    const terms = termFields('jfine');
    // Signed-case deal. Old 75-lead / 72-lead figures must not become a cap,
    // even if current_terms_raw still mentions them.
    const line = packConfig.jfinePackLine(data.leads || []);
    if (terms && terms.renewalNote) line.renewalNote = terms.renewalNote;
    return [line];
  }
  if (client.key === 'henningsen') {
    const data = henningsen.getData();
    if (!data.updatedAt) return [];
    const terms = termFields('henningsen');
    const line = packConfig.henningsenPackLine(data.leads || []);
    if (terms && (terms.cap || terms.packLeads)) line.purchased = terms.cap || terms.packLeads;
    if (terms && terms.pricePerLead) line.pricePerLead = terms.pricePerLead;
    if (terms && terms.renewalNote) line.renewalNote = terms.renewalNote;
    return [line];
  }
  if (client.key === 'bryan') {
    const data = bryan.getData();
    if (!data.updatedAt) return [];
    const terms = termFields('bryan');
    const size = (terms && (terms.cap || terms.packLeads)) || sheetSize(client);
    if (size == null) return [];
    const from = packConfig.bryan.from;
    const delivered = (data.leads || []).filter((l) => l.createdDate >= from).length;
    return compose(client, size, delivered, {
      label: 'From Nov 16',
      renewalNote: (terms && terms.renewalNote) || packConfig.bryan.renewalNote,
      pricePerLead: terms && terms.pricePerLead,
    });
  }
  if (client.key === 'sasooness-wa') {
    const data = sasooness.getData();
    if (!data.updatedAt) return [];
    const invoices = waInvoices(data.leads || []);
    const open = invoices[invoices.length - 1];
    if (!open) return [];
    const line = compose(client, open.purchased, open.leads, { label: 'Invoice ' + open.n })[0];
    if (open.capacity > open.billableTarget) {
      line.history = open.billableTarget + ' billable · ' + (open.capacity - open.billableTarget) + ' replacement slots owed by invoices 1 and 2';
    }
    line.replacements = invoices;
    line.replacement = { owed: open.owed, delivered: open.delivered, still: open.still, outOfState: open.outOfState, invalidPhone: open.invalidPhone };
    return [line];
  }
  return [];
}

function decorate(clients, opts) {
  const includeWhop = !opts || opts.includeWhop !== false;
  return (clients || []).map((client) => {
    const lines = lineFor(client);
    const next = { ...client, packs: lines, account: accountOf(client) };
    if (includeWhop) next.whop = whopFor(client);
    return next;
  });
}

function billingFor(keys, opts) {
  const includeWhop = !!(opts && opts.includeWhop);
  const wanted = new Set(keys || []);
  const standIns = [...wanted].map((key) => ({
    key,
    kind: (key === 'km' || key === 'sasooness-az' || key === 'b2b') ? 'Agency' : 'PPL',
    name: {
      bryan: 'Bryan Rodriguez', ruy: 'Ruy Mireles', henningsen: 'Henningsen Injury Attorneys', km: 'KM Law', walker: 'Walker PPL', b2b: 'B2B',
      jfine: 'J Fine Law Group',
      'sasooness-wa': 'Sasooness Washington', 'sasooness-az': 'Sasooness Arizona',
    }[key] || key,
    state: { 'sasooness-wa': 'WA', 'sasooness-az': 'AZ', bryan: 'TX', ruy: 'TX', henningsen: 'GA', km: 'PA', jfine: 'PA' }[key] || '',
  }));
  const lines = [];
  const seen = new Set();
  for (const client of standIns) {
    for (const line of lineFor(client)) {
      const id = line.label + '|' + line.purchased + '|' + line.remaining;
      if (seen.has(id)) continue;
      seen.add(id);
      if (includeWhop) line.whop = whopFor(client);
      lines.push(line);
    }
  }
  const billing = { loaded: sheetLoaded, lines };
  if (includeWhop) {
    billing.whop = (lines.find((l) => l.whop && (l.whop.matched || l.whop.source === 'sheet')) || {}).whop
      || whopFor(standIns[0] || { key: '', name: '' });
  }
  return billing;
}

module.exports = { noteSheet, renewalOf, dailyPace, decorate, billingFor, refreshWhop, accountOf, waInvoices };
