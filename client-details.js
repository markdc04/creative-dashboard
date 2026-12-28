// Client Details from ClickUp. The token never leaves the server. Without
// CLICKUP_API_TOKEN the section says ClickUp is not connected, and the pack
// panel keeps its existing rules.
const https = require('https');
const dealSheets = require('./deal-sheets');

const CLIENTS = {
  bryan: { terms: '1gaakyhhck0', onboarding: '868ghywz7' },
  ruy: { terms: '1gaakyhhck1', onboarding: '1gaakyhgjmg' },
  'sasooness-wa': { terms: '1gaakyhhhf7', onboarding: '868mvj4ht' },
  'sasooness-az': { terms: '1gaakyhhhf7', onboarding: '868mvj4ht' },
  km: { terms: '1gaakyhhhf3', onboarding: '868bwtkgk' },
  walker: { terms: '1gaakyhhd11', onboarding: '868fftr3u' },
  henningsen: { terms: '1gaakyhkd03' },
  jfine: { terms: '1gaakyhj23j' },
};

const TTL_MS = 10 * 60 * 1000;
let cache = { at: 0, connected: false, byKey: {} };

function money(text) {
  const m = String(text || '').replace(/,/g, '').match(/\$(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}
function leads(text, re) {
  const m = String(text || '').match(re);
  return m ? Number(m[1]) : null;
}

// The "Current terms" block is free text. Pull the fields we show, and always
// keep the block itself so a failed parse still has something to display.
function parseCurrentTerms(markdown) {
  const md = String(markdown || '');
  const section = md.match(/(?:\*\*)?(?:Current terms|Starting terms)[^\n]*?(?:\*\*)?\s*\n([\s\S]*?)(?=\n## |\n# |$)/i);
  const raw = section ? section[1].trim() : '';
  if (!raw) return { parsed: false, raw: md.slice(0, 4000), fields: {} };
  const bullets = raw.split('\n').map((l) => l.replace(/^\s*[\*\-]\s+/, '').replace(/\*\*/g, '').trim()).filter(Boolean);
  const text = bullets.join('\n');
  const paid = text.match(/\$[\d,]+(?:\.\d+)?\s+paid\s+([A-Za-z]+\s+\d{1,2},\s+\d{4})/i)
    || text.match(/paid\s+(\d{4}-\d{2}-\d{2})/i);
  const deal = text.match(/(\d+)\s+leads at \$(\d+(?:\.\d+)?)/i);
  const stateLine = text.match(/state(?:\(s\))?:\s*([A-Za-z][A-Za-z .]+)/i);
  const stateNames = { texas: 'TX', georgia: 'GA', pennsylvania: 'PA', arizona: 'AZ', washington: 'WA' };
  let state = null;
  if (stateLine) {
    const name = stateLine[1].trim().replace(/\.$/, '');
    state = stateNames[name.toLowerCase()] || (name.length === 2 ? name.toUpperCase() : name);
  }
  const fields = {
    amountPaid: money((text.match(/pack:[^\n]*/i) || [])[0]) || money((text.match(/\$[\d,]+(?:\.\d+)?\s+total/i) || [])[0]),
    paidDate: paid ? paid[1] : null,
    pricePerLead: leads(text, /\$(\d+(?:\.\d+)?)\s*\/\s*lead/i) || (deal ? Number(deal[2]) : null),
    cap: leads(text, /(\d+)\s*-?\s*lead cap/i) || (deal ? Number(deal[1]) : null),
    leadsPerMonth: leads(text, /(\d+)\s+leads\s*\/\s*month/i),
    leadsPerDay: leads(text, /(\d+)\s+leads\s*\/\s*day/i),
    state,
    packLeads: leads(text, /(\d+)\s*-?\s*lead cap/i) || leads(text, /(\d+)\s+leads\s*\/\s*month/i) || (deal ? Number(deal[1]) : null),
  };
  const signedGoal = text.match(/(\d+)\s+signed[\s-]*cases?/i) || md.match(/(\d+)\s+signed[\s-]*cases?/i);
  const signedCaseModel = /signed[\s-]*case/i.test(md);
  const statesLeadPrice = /(\d+)\s+leads at \$/i.test(text) || /lead cap/i.test(text) || /\$(\d+(?:\.\d+)?)\s*\/\s*lead/i.test(text);
  // A signed-case block with no lead price stays blank. An older "50 leads at $500"
  // line elsewhere in the task must not put that cap back. J Fine's history still
  // names 75 leads at $265 and 72 leads; the later signed-case change wins.
  if ((signedGoal && !statesLeadPrice) || (signedCaseModel && /signed case model|signed-case/i.test(md))) {
    fields.packLeads = null;
    fields.pricePerLead = null;
    fields.cap = null;
    if (signedGoal) fields.signedGoal = Number(signedGoal[1]);
  } else {
    const later = [...md.matchAll(/(\d+)\s+leads at \$(\d+(?:\.\d+)?)/gi)];
    if (later.length) {
      const last = later[later.length - 1];
      fields.packLeads = Number(last[1]);
      fields.cap = Number(last[1]);
      fields.pricePerLead = Number(last[2]);
    }
  }
  if (fields.cap == null && fields.packLeads != null) fields.cap = fields.packLeads;
  const parsed = Object.values(fields).some((v) => v != null);
  return { parsed, raw, fields, bullets };
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
// Structured fields on the history task win over the free-text guess.
function applyTaskFields(task, fields) {
  const out = Object.assign({}, fields);
  for (const f of (task && task.custom_fields) || []) {
    if (f.value == null || f.value === '') continue;
    if (f.name === 'Price per lead') out.pricePerLead = num(f.value);
    else if (f.name === 'Leads bought (this cycle)') out.packLeads = num(f.value);
    else if (f.name === 'Monthly cap (leads/month)') out.leadsPerMonth = num(f.value);
    else if (f.name === 'Daily cap (leads/day)') out.leadsPerDay = num(f.value);
    else if (f.name === 'Cycle budget / prepay') out.cycleBudget = num(f.value);
    else if (f.name === 'States') out.state = String(f.value).trim();
    else if (f.name === 'Current cycle #') out.cycle = num(f.value);
  }
  if (out.cap == null) out.cap = out.packLeads || out.leadsPerMonth || null;
  if (out.amountPaid == null && out.cycleBudget != null && out.pricePerLead != null) out.amountPaid = out.cycleBudget;
  return out;
}
function onboardingOf(task) {
  const fields = {};
  for (const f of (task && task.custom_fields) || []) {
    if (f.value == null || f.value === '') continue;
    if (f.name === 'Ad Budget') fields.adBudget = Number(f.value);
    else if (f.name === 'Target State(s)') fields.states = (Array.isArray(f.value) ? f.value : []).map((v) => v.label || v.name || v).filter(Boolean);
    else if (f.name === 'Ad Target State' && f.value) fields.states = [String(f.value).trim()];
    else if (f.name === 'Campaign Start Date' && f.type === 'date') fields.campaignStart = new Date(Number(f.value)).toISOString().slice(0, 10);
    else if (f.name === 'Date Resumed' && f.type === 'date') fields.dateResumed = new Date(Number(f.value)).toISOString().slice(0, 10);
    else if (f.name === 'Branded Landing Page') fields.brandedLanding = f.value;
    else if (f.name === 'Generic Landing Page') fields.genericLanding = f.value;
    else if (f.name === 'Landing Page URL') fields.landingPage = f.value;
  }
  return fields;
}

function clickupGet(id) {
  const token = process.env.CLICKUP_API_TOKEN;
  return new Promise((resolve, reject) => {
    const req = https.request('https://api.clickup.com/api/v2/task/' + encodeURIComponent(id) + '?include_markdown_description=true', {
      method: 'GET',
      headers: { Authorization: token, Accept: 'application/json' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('ClickUp ' + res.statusCode));
          return;
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('ClickUp request timed out')));
    req.end();
  });
}

async function loadOne(key) {
  const cfg = CLIENTS[key];
  if (!cfg) return null;
  const termsTask = await clickupGet(cfg.terms);
  const description = termsTask.markdown_description || termsTask.description || termsTask.text_content || '';
  const terms = parseCurrentTerms(description);
  const fields = applyTaskFields(termsTask, terms.fields);
  const parsed = terms.parsed || Object.values(fields).some((v) => v != null);
  let onboarding = {};
  if (cfg.onboarding) {
    try {
      const obTask = await clickupGet(cfg.onboarding);
      onboarding = onboardingOf(obTask);
      onboarding.status = typeof obTask.status === 'string' ? obTask.status : (obTask.status && obTask.status.status) || '';
      const lp = String(obTask.markdown_description || obTask.description || '').match(/landing page:\s*(https?:\/\/\S+)/i);
      if (lp && !onboarding.landingPage && !onboarding.genericLanding && !onboarding.brandedLanding) {
        onboarding.landingPage = lp[1].replace(/[).,]+$/, '');
      }
    } catch (err) { onboarding = { error: err.message }; }
  }
  return {
    key,
    taskId: cfg.terms,
    taskUrl: 'https://app.clickup.com/t/' + cfg.terms,
    parsed,
    fields,
    raw: terms.raw,
    onboarding,
  };
}

async function refresh() {
  if (!process.env.CLICKUP_API_TOKEN) {
    cache = { at: Date.now(), connected: false, byKey: {} };
    return cache;
  }
  if (cache.connected && Date.now() - cache.at < TTL_MS) return cache;
  const byKey = {};
  let error = null;
  for (const key of Object.keys(CLIENTS)) {
    try { byKey[key] = await loadOne(key); }
    catch (err) { error = err.message; byKey[key] = { key, parsed: false, raw: '', fields: {}, error: err.message }; }
  }
  cache = { at: Date.now(), connected: true, byKey, error };
  return cache;
}

function forKeys(keys) {
  const fromSheet = dealSheets.detailsForKeys(keys);
  if (fromSheet.length) return { connected: true, source: 'sheet', clients: fromSheet };
  if (process.env.CLICKUP_API_TOKEN) {
    if (!cache.at) return { connected: true, loading: true, clients: [] };
    const list = (keys || []).map((key) => cache.byKey[key]).filter(Boolean);
    return { connected: true, source: 'clickup', clients: list, error: cache.error || null };
  }
  if (dealSheets.detailsReady()) return { connected: true, source: 'sheet', clients: [], empty: true };
  return { connected: false, label: 'ClickUp not connected' };
}

module.exports = { CLIENTS, parseCurrentTerms, refresh, forKeys };
