// Overview rows, computed from the same caches and rules as each client dashboard.
// Lead and signed counts use the modules' own classified records (duplicates already
// removed, RETAINED / Client / Signed Up already decided). Money uses the same
// prices and spend split the dashboard tiles use. A range of null is "all time",
// which is the range each dashboard opens on.
const bryan = require('./bryan');
const ruy = require('./ruy');
const jfine = require('./jfine');
const henningsen = require('./henningsen');
const sasooness = require('./sasooness');
const km = require('./km');
const b2b = require('./b2b');
const walker = require('./walker');
const { programOfLead, programOfSigned } = require('./sasooness-public/program');
const math = require('./shared/client-math');

const BRYAN_PRICE = 350;
const BRYAN_FEE = { '2026-09': 1250, '2026-10': 1250 };
const BRYAN_AUGUST = 20000;
const packConfig = require('./shared/pack-config');
const WA_PRICE = 425;

function inRange(date, start, end) {
  if (!date) return false;
  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}
function round2(n) { return n == null || !isFinite(n) ? null : Math.round(n * 100) / 100; }
function pack(row, extra) {
  const unnetted = !!(extra && extra.unnetted);
  const margin = !unnetted && row.revenue > 0 && row.profit != null ? row.profit / row.revenue : null;
  return {
    ...row, ...extra,
    revenue: round2(row.revenue), cost: round2(row.cost), profit: round2(row.profit),
    clientAdSpend: round2(row.clientAdSpend),
    margin,
  };
}
function missing(name, source, err, place) {
  const p = place || {};
  return {
    key: p.key || name, name, href: p.href || null, state: p.state || '', stateLabel: p.stateLabel || 'Other', leads: null, signed: null,
    revenue: null, cost: null, profit: null, margin: null, clientAdSpend: null, costPerLead: null, costPerCase: null, kind: '',
    source, error: err || (source + ' has not loaded'), updatedAt: null, detail: [],
  };
}

function bryanRow(start, end) {
  let data;
  try { data = bryan.getData(); } catch (err) { return missing('Bryan Rodriguez', 'Bryan CRM sheet', err.message, { key: 'bryan', href: '/bryan/', state: 'TX', stateLabel: 'Texas' }); }
  if (!data.updatedAt || !(data.leads || []).length) return missing('Bryan Rodriguez', 'Bryan CRM sheet', data.lastError, { key: 'bryan', href: '/bryan/', state: 'TX', stateLabel: 'Texas' });
  const leads = data.leads.filter((l) => inRange(l.createdDate, start, end));
  const signed = leads.filter((l) => l.status === 'Signed');
  const spend = math.sharedCampaignSpend(leads, data.walker, { skip: math.bryanSkip }).total;
  const billable = leads.filter((l) => l.billable !== false).length;
  const revenue = billable * BRYAN_PRICE;
  const months = new Set(leads.map((l) => l.createdDate.slice(0, 7)).filter((m) => m === '2026-08' || BRYAN_FEE[m] != null));
  const fee = [...months].reduce((a, m) => {
    if (m === '2026-08') {
      const aug = leads.filter((l) => l.createdDate.slice(0, 7) === '2026-08' && l.billable !== false).length * BRYAN_PRICE;
      return a + (BRYAN_AUGUST - aug);
    }
    return a + BRYAN_FEE[m];
  }, 0);
  const spendMissing = !(data.walker.spendDaily || []).length && leads.length;
  const profit = spendMissing ? null : revenue + fee - spend;
  return pack({
    revenue: spendMissing ? null : revenue + fee, cost: spendMissing ? null : spend, profit,
  }, {
    key: 'bryan', name: 'Bryan Rodriguez', href: '/bryan/', state: 'TX', stateLabel: 'Texas', kind: 'PPL',
    leads: leads.length, signed: signed.length,
    costPerLead: leads.length ? spend / leads.length : null,
    costPerCase: signed.length ? spend / signed.length : null,
    source: 'Bryan dashboard · CRM notes, duplicates removed, RETAINED counts as signed' + (spendMissing ? ' · shared-campaign spend has not loaded' : ''),
    error: spendMissing ? 'Bryan ad spend (shared Texas campaigns) has not loaded' : null,
    updatedAt: data.updatedAt,
    detail: leads.map((l) => ({ date: l.createdDate, label: l.name || 'Lead', kind: l.status === 'Signed' ? 'signed' : 'lead' })),
  });
}

function ruyRow(start, end) {
  let data;
  try { data = ruy.getData(); } catch (err) { return missing('Ruy Mireles', 'Ruy pack tracker', err.message, { key: 'ruy', href: '/ruy/', state: 'TX', stateLabel: 'Texas' }); }
  if (!data.updatedAt || !(data.leads || []).length) return missing('Ruy Mireles', 'Ruy pack tracker', data.lastError, { key: 'ruy', href: '/ruy/', state: 'TX', stateLabel: 'Texas' });
  const leads = data.leads.filter((l) => inRange(l.createdDate, start, end));
  const signed = leads.filter((l) => l.status === 'Signed');
  const spend = ruy.campaignSpend(leads, data.walker).total;
  const figures = packConfig.ruyFigures(data.leads, { start, end });
  const spendMissing = !(data.walker.spendDaily || []).length && leads.length;
  const revenue = spendMissing ? null : figures.revenue;
  const profit = revenue == null ? null : revenue - spend;
  const tagged = (data.leads || []).some((l) => l.invoice >= 1);
  return pack({ revenue, cost: spendMissing ? null : spend, profit }, {
    key: 'ruy', name: 'Ruy Mireles', href: '/ruy/', state: 'TX', stateLabel: 'Texas', kind: 'PPL',
    leads: leads.length, signed: signed.length,
    costPerLead: leads.length ? spend / leads.length : null,
    costPerCase: signed.length ? spend / signed.length : null,
    orderOutsideRange: !!(figures.orderOutsideRange && revenue == null && !spendMissing),
    source: (tagged
      ? 'Ruy pack tracker · 1st Invoice is a fixed $25,000 · 2nd Invoice counts signed cases toward 7, no lead cap · ad spend on Date received · $25,000 order'
      : 'Ruy pack tracker · every Pack tab · ad spend on each lead’s Date received · cycle from Dec 8, 2026 has no lead cap · signed cases toward 7 · $25,000 order')
      + (spendMissing ? ' · shared-campaign spend has not loaded' : ''),
    error: spendMissing ? 'Ruy ad spend (shared Texas campaigns) has not loaded' : null,
    updatedAt: data.updatedAt,
    detail: leads.map((l) => ({ date: l.createdDate, label: l.name || 'Lead', kind: l.status === 'Signed' ? 'signed' : 'lead' })),
  });
}

function jfineRow(start, end) {
  let data;
  try { data = jfine.getData(); } catch (err) { return missing('J Fine Law Group', 'J Fine pack tracker', err.message, { key: 'jfine', href: '/jfine/', state: 'PA', stateLabel: 'Pennsylvania' }); }
  if (!data.updatedAt) return missing('J Fine Law Group', 'J Fine pack tracker', data.lastError, { key: 'jfine', href: '/jfine/', state: 'PA', stateLabel: 'Pennsylvania' });
  const leads = (data.leads || []).filter((l) => inRange(l.createdDate, start, end));
  const signed = leads.filter((l) => l.status === 'Signed');
  const spend = jfine.campaignSpend(leads, data.walker).total;
  const figures = packConfig.jfineFigures(data.leads || [], { start, end });
  const spendMissing = !(data.walker.spendDaily || []).length && leads.length;
  const revenue = spendMissing ? null : figures.revenue;
  const profit = revenue == null ? null : revenue - spend;
  return pack({ revenue, cost: spendMissing ? null : spend, profit }, {
    key: 'jfine', name: 'J Fine Law Group', href: '/jfine/', state: 'PA', stateLabel: 'Pennsylvania', kind: 'PPL',
    leads: leads.length, signed: signed.length,
    costPerLead: leads.length ? spend / leads.length : null,
    costPerCase: signed.length ? spend / signed.length : null,
    orderOutsideRange: !!(figures.orderOutsideRange && revenue == null && !spendMissing),
    source: 'J Fine pack tracker · signed cases toward 6, no lead cap · ad spend on Date received · PA campaign CPL split with KM Law and overflow · $19,100 order'
      + (spendMissing ? ' · shared PA spend has not loaded' : ''),
    error: spendMissing ? 'J Fine ad spend (shared PA campaign) has not loaded' : null,
    updatedAt: data.updatedAt,
    detail: leads.map((l) => ({ date: l.createdDate, label: l.name || 'Lead', kind: l.status === 'Signed' ? 'signed' : 'lead' })),
  });
}

function henningsenRow(start, end) {
  let data;
  try { data = henningsen.getData(); } catch (err) { return missing('Henningsen Injury Attorneys', 'Henningsen pack tracker', err.message, { key: 'henningsen', href: '/henningsen/', state: 'GA', stateLabel: 'Georgia' }); }
  if (!data.updatedAt || !(data.leads || []).length) return missing('Henningsen Injury Attorneys', 'Henningsen pack tracker', data.lastError, { key: 'henningsen', href: '/henningsen/', state: 'GA', stateLabel: 'Georgia' });
  const leads = data.leads.filter((l) => inRange(l.createdDate, start, end));
  const signed = leads.filter((l) => l.status === 'Signed');
  const spend = henningsen.campaignSpend(data.leads, data.spendDaily, { start, end }).total;
  const figures = packConfig.henningsenFigures(data.leads, { start, end });
  const spendMissing = !(data.spendDaily || []).length && leads.length;
  const revenue = spendMissing ? null : figures.revenue;
  const profit = revenue == null ? null : revenue - spend;
  return pack({ revenue, cost: spendMissing ? null : spend, profit }, {
    key: 'henningsen', name: 'Henningsen Injury Attorneys', href: '/henningsen/', state: 'GA', stateLabel: 'Georgia', kind: 'PPL',
    leads: leads.length, signed: signed.length,
    costPerLead: leads.length ? spend / leads.length : null,
    costPerCase: signed.length ? spend / signed.length : null,
    source: 'Henningsen pack tracker · 50 GA leads at $412 · own campaign GA Performance - YT - LF - 12 21 26 from Dec 21, 2026' + (spendMissing ? ' · campaign spend has not loaded' : ''),
    error: spendMissing ? 'Henningsen ad spend has not loaded' : null,
    updatedAt: data.updatedAt,
    detail: leads.map((l) => ({ date: l.createdDate, label: l.name || 'Lead', kind: l.status === 'Signed' ? 'signed' : 'lead' })),
  });
}

function isSignedCase(l) { return !!(l.signedUpDate && String(l.signedUpDate).trim()); }
function pacificToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function sasoonessRows(start, end) {
  let data;
  try { data = sasooness.getData(); } catch (err) {
    return [missing('Sasooness', 'Sasooness intake workbook', err.message, { key: 'sasooness', href: '/sasooness/', state: 'AZ', stateLabel: 'Arizona' })];
  }
  if (!data.updatedAt || !(data.leads || []).length) return [missing('Sasooness', 'Sasooness intake workbook', data.lastError, { key: 'sasooness', href: '/sasooness/', state: 'AZ', stateLabel: 'Arizona' })];
  const allTime = !start && !end;
  const partner = (leads) => math.sharedCampaignSpend(leads, data.walker, { floorAtSent: false, dateOf: (l) => l.createdDate }).total;
  const waLeads = data.leads.filter((l) => programOfLead(l) === 'ppl' && inRange(l.createdDate, start, end));
  const waSigned = data.leads.filter((l) => programOfSigned(l) === 'ppl' && isSignedCase(l) && inRange(l.signedUpDate, start, end));
  const waOwn = (data.campaignSpend || []).filter((r) => math.isWaOwnSpend(r) && inRange(r.date, start, end)).reduce((a, r) => a + r.spend, 0);
  // Walker Agency WA is A÷B×C before Dec 3 and the whole day from Dec 3. Drop the share
  // rows on those later days so the full day is not added on top of them.
  const waWalker = math.dropWalkerWaFullDays(math.sharedCampaignSpend(waLeads, data.walker, { floorAtSent: false, dateOf: (l) => l.createdDate }));
  const waFull = math.walkerWaFullSpend(data.walker, { from: start || undefined, to: end || undefined });
  const waCost = waWalker.total + waFull.total + waOwn;
  const waSpendReady = ((data.walker && data.walker.spendDaily) || []).length > 0 || (data.campaignSpend || []).some(math.isWaOwnSpend);
  const waRevenue = WA_PRICE * waLeads.length;
  const azLeads = data.leads.filter((l) => programOfLead(l) === 'agency' && inRange(l.createdDate, start, end));
  const azSigned = data.leads.filter((l) => programOfSigned(l) === 'agency' && isSignedCase(l) && inRange(l.signedUpDate, start, end));
  const azOwnRows = (data.campaignSpend || []).filter((r) => !math.isWaOwnSpend(r));
  const azOwn = azOwnRows.filter((r) => inRange(r.date, start, end)).reduce((a, r) => a + r.spend, 0);
  const azCost = partner(azLeads) + azOwn;
  // The Agency tab has no profit tile. Marketing Fee is the open invoice's 35% (or the
  // pre-September contract when no invoice has started). Which invoice is open follows the
  // same spend-down as the Sasooness page: own AZ ads plus the Lead Prosper / WAGENCY AZ
  // share, through asOf, not just the dates on screen. Ad spend shown here stays the range's.
  const asOf = end || pacificToday();
  const invoiceLeads = (data.leads || []).filter((l) => programOfLead(l) === 'agency' && l.createdDate && l.createdDate <= asOf);
  const invoicePartner = math.sharedCampaignSpend(invoiceLeads, data.walker, { floorAtSent: false, dateOf: (l) => l.createdDate });
  const invoiceRows = azOwnRows.concat((invoicePartner.days || []).map((d) => ({ date: d.date, spend: d.deduct || 0 })));
  const invoice = allTime || asOf >= math.AGENCY_INVOICE_FROM ? math.agencyInvoiceFee(invoiceRows, asOf) : null;
  const scheduleFee = invoice ? 0 : scheduleFeeBeforeSeptember(data.settings && data.settings.schedule, start, end);
  const azFee = invoice ? invoice.fee : scheduleFee;
  const azFeeMissing = !azFee;
  const detail = (rows, kind, dateOf) => rows.slice(0, 400).map((l) => ({ date: dateOf(l), label: l.name || l.channel || 'Lead', kind }));
  const feeNote = invoice ? invoice.label + ' · 35% marketing fee. Client ad spend is not subtracted.' : 'Contract marketing fee. Client ad spend is not subtracted.';
  return [
    pack({ revenue: waSpendReady ? waRevenue : null, cost: waSpendReady ? waCost : null, profit: waSpendReady ? waRevenue - waCost : null }, {
      key: 'sasooness-wa', name: 'Sasooness · Washington', href: '/sasooness/', state: 'WA', stateLabel: 'Washington', kind: 'PPL',
      leads: waLeads.length, signed: waSigned.length,
      costPerLead: waLeads.length ? waCost / waLeads.length : null,
      costPerCase: waSigned.length ? waCost / waSigned.length : null,
      source: 'Sasooness dashboard · PPL (WA). Profit is $425 × leads minus ad spend',
      error: waSpendReady ? null : 'Sasooness ad spend has not loaded', updatedAt: data.updatedAt,
      detail: detail(waLeads, 'lead', (l) => l.createdDate).concat(detail(waSigned, 'signed', (l) => l.signedUpDate)),
    }),
    pack({
      revenue: azFeeMissing ? null : azFee,
      cost: null,
      profit: azFeeMissing || !allTime ? null : azFee,
      clientAdSpend: azCost,
    }, {
      key: 'sasooness-az', name: 'Sasooness · Arizona', href: '/sasooness/', state: 'AZ', stateLabel: 'Arizona', kind: 'Agency',
      unnetted: !azFeeMissing,
      leads: azLeads.length, signed: azSigned.length,
      costPerLead: azLeads.length ? azCost / azLeads.length : null,
      costPerCase: azSigned.length ? azCost / azSigned.length : null,
      source: 'Sasooness dashboard · Agency (AZ). ' + (azFeeMissing ? '' : feeNote),
      profitNote: feeNote,
      marginNote: 'No margin. Ad spend is the client’s.',
      error: azFeeMissing ? 'Sasooness contract schedule has not loaded, so the Arizona fee cannot be calculated' : null,
      updatedAt: data.updatedAt,
      detail: detail(azLeads, 'lead', (l) => l.createdDate).concat(detail(azSigned, 'signed', (l) => l.signedUpDate)),
    }),
  ];
}
// Same walk as the Sasooness page's contractForRange: each day before September uses the
// schedule row in effect that day, and a month past the last row keeps that last row.
function scheduleFeeBeforeSeptember(schedule, start, end) {
  if (!schedule || !schedule.length) return 0;
  const first = schedule[0].month + '-01';
  const last = schedule[schedule.length - 1];
  const from = start || first;
  const to = end || (last.month < '2026-09' ? '2026-08-31' : last.month + '-28');
  let fee = 0;
  for (let d = new Date(from + 'T00:00:00Z'), stop = new Date(to + 'T00:00:00Z'); d <= stop; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 7);
    if (key < schedule[0].month || key >= '2026-09') continue;
    const day = d.getUTCDate();
    let row = null;
    for (const r of schedule) {
      if (r.month > key || (r.month === key && r.day > day)) break;
      row = r;
    }
    if (!row) continue;
    const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    fee += (row.fee || 0) / days;
  }
  return fee;
}
function kmRow(start, end) {
  let data;
  try { data = km.getData(); } catch (err) { return missing('KM Law', 'KM Law workbook', err.message, { key: 'km', href: '/km/', state: 'PA', stateLabel: 'Pennsylvania' }); }
  if (!data.updatedAt) return missing('KM Law', 'KM Law workbook', data.lastError, { key: 'km', href: '/km/', state: 'PA', stateLabel: 'Pennsylvania' });
  const spendRows = []
    .concat((data.googleDaily || []).map((r) => ({ date: r.date, spend: r.spend })))
    .concat((data.metaDaily || []).map((r) => ({ date: r.date, spend: r.spend })));
  const spendDates = spendRows.map((r) => r.date).filter(Boolean).sort();
  const first = spendDates[0] || null;
  const leadRows = (data.leadsDaily || []).filter((r) => (!first || r.date >= first) && inRange(r.date, start, end));
  const leads = leadRows.reduce((a, r) => a + (r.leads || 0), 0);
  const cases = (data.cases || []).filter((c) => (!first || c.conversionDate >= first) && inRange(c.conversionDate, start, end));
  const spend = spendRows.filter((r) => inRange(r.date, start, end)).reduce((a, r) => a + (r.spend || 0), 0);
  const feeRate = (data.settings && data.settings.feePerLead) || 35;
  const revenue = leads * feeRate;
  const leadsMissing = !!(data.newSheetError && leads === 0);
  const note = leadsMissing ? 'KM Law (PA) sheet: ' + data.newSheetError : (data.newSheetError ? 'KM Law (PA) sheet: ' + data.newSheetError : null);
  return pack({ revenue: leadsMissing ? null : revenue, cost: null, profit: leadsMissing ? null : revenue, clientAdSpend: leadsMissing ? null : spend }, {
    key: 'km', name: 'KM Law', href: '/km/', state: 'PA', stateLabel: 'Pennsylvania', kind: 'Agency',
    unnetted: !leadsMissing,
    leads: leadsMissing ? null : leads, signed: cases.length,
    costPerLead: leads ? spend / leads : null,
    costPerCase: cases.length ? spend / cases.length : null,
    source: 'KM dashboard · signed cases before Dec 1 from ALL CLIENT CASES, from Dec 1 from the n8n signed-cases tab · Marketing Fee is leads × the per-lead fee. Ad spend is the client’s and is not subtracted',
    profitNote: 'Marketing fee. Client ad spend is not subtracted.',
    marginNote: 'No margin. Ad spend is the client’s.',
    error: note, updatedAt: data.updatedAt,
    detail: cases.slice(0, 400).map((c) => ({ date: c.conversionDate, label: c.name || 'Case', kind: 'signed' })),
  });
}

const PAYMENTS = {
  'ruy mireles': { amount: 25000, date: '2026-11-03' },
  'bryan rodriguez': { amount: 30000, date: '2026-11-07' },
};
function b2bRow(start, end) {
  let data;
  try { data = b2b.getData(); } catch (err) { return missing('B2B', 'B2B pipeline sheet', err.message, { key: 'b2b', href: '/b2b/', state: 'B2B', stateLabel: 'B2B' }); }
  if (!data.updatedAt || !(data.leads || []).length) return missing('B2B', 'B2B pipeline sheet', data.lastError, { key: 'b2b', href: '/b2b/', state: 'B2B', stateLabel: 'B2B' });
  const leads = data.leads.filter((l) => inRange(l.date, start, end));
  const won = data.leads.filter((l) => {
    const pay = PAYMENTS[(l.name || '').trim().toLowerCase()] || (l.paymentDate ? { amount: 0, date: l.paymentDate } : null);
    if (!/^won\b/i.test(l.stage || '') || !pay) return false;
    return inRange(pay.date, start, end);
  });
  const revenue = won.reduce((a, l) => a + ((PAYMENTS[(l.name || '').trim().toLowerCase()] || {}).amount || 0), 0);
  const spend = (data.adSpendDaily || []).filter((r) => inRange(r.date, start, end)).reduce((a, r) => a + (r.spend || 0), 0);
  return pack({ revenue, cost: null, profit: null, clientAdSpend: spend }, {
    key: 'b2b', name: 'B2B', href: '/b2b/', state: 'B2B', stateLabel: 'B2B', kind: 'Not combined',
    unnetted: true,
    leads: leads.length, signed: won.length,
    costPerLead: null,
    costPerCase: null,
    source: 'B2B dashboard · payments received and ad spend stay in separate tiles',
    profitNote: 'Not combined. The B2B page does not subtract ad spend from payments.',
    marginNote: 'Not combined.',
    error: null, updatedAt: data.updatedAt,
    detail: won.map((l) => ({ date: (PAYMENTS[(l.name || '').trim().toLowerCase()] || {}).date || l.paymentDate, label: l.firmName || l.name || 'Deal', kind: 'signed' })),
  });
}

// Same adjustments the Walker Global PPL screen adds on top of the ca-nw rows.
const WALKER_AD_CORRECTIONS = [
  { adName: 'LF - NewDeskHook - Texas', from: '2026-08-03', to: '2026-08-05', amount: 8729.72 },
  { adName: 'LF - TX - HeliQConfrontationRonV2 - 2', from: '2026-08-03', to: '2026-08-05', amount: 1647.12 },
  { adName: 'LF - YouHaveToSeeThisVillainRon - TX', from: '2026-08-03', to: '2026-08-05', amount: 329.42 },
  { adName: 'LF - MessageForYouVillainRon - TX', from: '2026-08-03', to: '2026-08-05', amount: 164.71 },
  { adName: 'Long Form - YouHaveSeeThisConfrontRonTX', from: '2026-08-03', to: '2026-08-05', amount: 329.42 },
  { adName: 'Long Form - MessageForYouConfrontRonTX', from: '2026-08-03', to: '2026-08-05', amount: 329.42 },
  { adName: 'LF - NewDeskHook - Texas', from: '2026-08-17', to: '2026-08-19', amount: 509.28 },
  { adName: 'LF - TX - HeliQConfrontationRonV2 - NC3', from: '2026-08-17', to: '2026-08-19', amount: 169.76 },
  { adName: 'LF - TX - HeliQConfrontationRonV2 - NC2', from: '2026-08-17', to: '2026-08-19', amount: 339.52 },
];
const WALKER_HISTORICAL = [
  { from: '2026-02-09', to: '2026-02-15', amount: 8791.25 },
  { from: '2026-02-16', to: '2026-02-28', amount: 44308.45 },
  { from: '2026-03-01', to: '2026-03-15', amount: 152368.81 },
  { from: '2026-03-16', to: '2026-03-23', amount: 7907.36 },
  { from: '2026-03-24', to: '2026-03-29', amount: 2292.08 },
];
const WALKER_LATE = [
  { from: '2026-07-01', to: '2026-07-05', amount: 21625 },
  { from: '2026-07-27', to: '2026-08-02', amount: 43193 },
  { from: '2026-08-31', to: '2026-09-06', amount: 52432 },
  { from: '2026-09-28', to: '2026-10-04', amount: 28285 },
];
function overlaps(start, end, from, to) {
  const a = start || '0000-01-01';
  const b = end || '9999-12-31';
  return a <= to && b >= from;
}
function walkerRow(start, end) {
  let rows;
  try { rows = walker.getData('ca-nw') || []; } catch (err) { return missing('Walker PPL', 'Walker Global PPL', err.message, { key: 'walker', href: '/walker/', state: 'Walker', stateLabel: 'Walker' }); }
  if (!rows.length) return missing('Walker PPL', 'Walker Global PPL (CA + NW)', 'Walker PPL rows have not loaded', { key: 'walker', href: '/walker/', state: 'Walker', stateLabel: 'Walker' });
  const iso = (v) => {
    const s = String(v || '');
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
    if (m) return m[1];
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
    return us ? us[3] + '-' + us[1].padStart(2, '0') + '-' + us[2].padStart(2, '0') : '';
  };
  const kept = rows.filter((r) => inRange(iso(r.date), start, end));
  const leads = kept.reduce((a, r) => a + (r.totalLeads || 0), 0);
  const signed = kept.reduce((a, r) => a + (r.currentQmva || 0), 0);
  const names = new Set(kept.map((r) => r.adName));
  let correction = 0;
  for (const c of WALKER_AD_CORRECTIONS) if (names.has(c.adName) && overlaps(start, end, c.from, c.to)) correction += c.amount;
  for (const c of WALKER_HISTORICAL) if (overlaps(start, end, c.from, c.to)) correction += c.amount;
  let late = 0;
  for (const c of WALKER_LATE) if (overlaps(start, end, c.from, c.to)) late += c.amount;
  const cost = kept.reduce((a, r) => a + (r.totalSpent || 0), 0) - correction;
  const revenue = kept.reduce((a, r) => a + (r.revenue || 0), 0);
  const profit = kept.reduce((a, r) => a + (r.profit || 0), 0) + correction + late;
  return pack({ revenue, cost, profit }, {
    key: 'walker', name: 'Walker PPL', href: '/walker/', state: 'Walker', stateLabel: 'Walker', kind: 'PPL',
    leads, signed,
    costPerLead: leads ? cost / leads : null,
    costPerCase: signed ? cost / signed : null,
    source: 'Walker dashboard · Global PPL (CA + NW), QMVA counted as signed',
    error: null, updatedAt: walker.getUpdatedAt('ca-nw'),
    detail: kept.slice(0, 400).map((r) => ({ date: iso(r.date), label: r.campaign || r.adName || 'Day', kind: 'lead' })),
  });
}

function addDaysIso(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function mondayOf(iso) {
  const dow = new Date(iso + 'T12:00:00Z').getUTCDay();
  return addDaysIso(iso, dow === 0 ? -6 : 1 - dow);
}
function metricSnap(row) {
  if (!row) return null;
  const leads = row.leads;
  const signed = row.signed;
  return {
    leads, signed, profit: row.profit,
    conversion: leads > 0 && signed != null ? signed / leads : null,
    costPerCase: row.costPerCase == null ? null : row.costPerCase,
  };
}

function statusOf(row, band) {
  if (row.error && row.leads == null) return { status: 'grey', statusNote: row.error };
  if (row.unnetted) {
    if (row.profit == null) return { status: 'separate', statusNote: row.profitNote || 'This page does not combine these figures' };
    if (row.profit < 0) return { status: 'red', statusNote: 'Fee is negative' };
    return { status: 'green', statusNote: row.profitNote || 'Marketing fee. Ad spend belongs to the client.' };
  }
  if (row.profit == null || row.margin == null) return { status: 'grey', statusNote: row.error || 'Profit is missing for this client' };
  if (row.profit < 0) return { status: 'red', statusNote: 'Losing money' };
  if (row.margin < band) return { status: 'orange', statusNote: 'Margin under ' + Math.round(band * 100) + '%' };
  return { status: 'green', statusNote: 'On track' };
}

function build({ band = 0.15, start = null, end = null, yesterday = null } = {}) {
  const rows = [bryanRow(start, end), ruyRow(start, end), jfineRow(start, end), henningsenRow(start, end), ...sasoonessRows(start, end), kmRow(start, end), walkerRow(start, end), b2bRow(start, end)];
  for (const row of rows) Object.assign(row, statusOf(row, band));
  const week = yesterday ? { start: mondayOf(yesterday), end: yesterday } : null;
  const weekRows = week ? [bryanRow(week.start, week.end), ruyRow(week.start, week.end), jfineRow(week.start, week.end), henningsenRow(week.start, week.end), ...sasoonessRows(week.start, week.end), kmRow(week.start, week.end), walkerRow(week.start, week.end), b2bRow(week.start, week.end)] : [];
  for (const row of rows) {
    row.overall = metricSnap(row);
    row.week = metricSnap(weekRows.find((w) => w.key === row.key));
  }
  const yRows = yesterday ? [bryanRow(yesterday, yesterday), ruyRow(yesterday, yesterday), jfineRow(yesterday, yesterday), henningsenRow(yesterday, yesterday), ...sasoonessRows(yesterday, yesterday), kmRow(yesterday, yesterday), walkerRow(yesterday, yesterday), b2bRow(yesterday, yesterday)] : [];
  const sum = (list, key) => list.reduce((a, r) => a + (r[key] || 0), 0);
  const priced = rows.filter((r) => r.profit != null);
  const waiting = rows.filter((r) => r.profit == null && !r.unnetted).map((r) => r.name);
  const revenue = sum(priced, 'revenue');
  const profit = sum(priced, 'profit');
  const yPriced = yRows.filter((r) => r.profit != null);
  const yWaiting = yRows.filter((r) => r.profit == null && !r.unnetted && !r.orderOutsideRange).map((r) => r.name);
  const yProfit = sum(yPriced, 'profit');
  const yRevenue = sum(yPriced, 'revenue');
  const counts = { red: 0, orange: 0, green: 0, grey: 0 };
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
  const times = rows.map((r) => r.updatedAt).filter(Boolean);
  const problems = rows.filter((r) => r.error).map((r) => ({ name: r.name, source: r.source, error: r.error }));
  return {
    clients: rows,
    totals: { leads: sum(rows, 'leads'), signed: sum(rows, 'signed'), revenue, profit, margin: revenue > 0 ? profit / revenue : null, hasData: waiting.length === 0 && priced.length > 0, waiting },
    yesterday: { profit: yWaiting.length ? null : yProfit, margin: yRevenue > 0 ? yProfit / yRevenue : null, hasData: yWaiting.length === 0 && yPriced.length > 0, waiting: yWaiting },
    counts, problems, updatedAt: times.length ? Math.min(...times) : null,
    week,
  };
}

module.exports = { build, bryanRow, ruyRow, jfineRow, henningsenRow, sasoonessRows, kmRow, b2bRow, walkerRow };
