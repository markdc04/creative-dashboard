// Checks the All Clients Overview rules against a small fake sheet. Run: node overview-check.js
const assert = require('assert');
const auth = require('./auth');
const overview = require('./overview');

const bg = {
  red: { red: 0.9, green: 0.2, blue: 0.2 },
  orange: { red: 0.95, green: 0.55, blue: 0.1 },
  green: { red: 0.2, green: 0.7, blue: 0.35 },
  grey: { red: 0.5, green: 0.5, blue: 0.5 },
};
const cell = (text, colour) => ({ text: text == null ? '' : String(text), bg: colour ? bg[colour] : null });
const row = (values) => values.map((v) => (v && typeof v === 'object' && 'text' in v ? v : cell(v)));

const HEAD = ['Client', 'Deal type', 'Leads sent MTD', 'Price per lead', 'Cost per lead', 'Cost per case', 'Profit per lead MTD', 'KPI: target cost per case', 'Replacement rate MTD', 'Status', 'Status note', 'raw_daily client key', 'State', 'Revenue MTD', 'Cost MTD', 'Profit MTD'];
function client(name, deal, key, state, money, extra) {
  const e = extra || {};
  return row([
    name, deal, e.sent || '', e.price || '', e.cpl || '',
    e.case == null ? '' : e.case, '', e.target == null ? '' : e.target,
    e.repl == null ? '' : e.repl, e.status || 'Green', e.note || '', key, state,
    money[0], money[1], money[2],
  ].map((v, i) => {
    if (i === 5 && e.caseColour) return cell(e.case, e.caseColour);
    if (i === 8 && e.replColour) return cell(e.repl, e.replColour);
    if (i === 15 && e.profitColour) return cell(money[2], e.profitColour);
    return v;
  }));
}

const grid = [
  row(['Data through', '2026-11-30']),
  row(['Period start', '2026-11-01']),
  row(HEAD),
  client('Bryan Rodriguez', 'pay-per-lead', 'Bryan', 'TX', [500, 2000, -1500], { sent: 10, repl: 0.1, case: 1500, target: 1200, status: 'Green' }),
  client('Ruy Mireles', 'pay-per-lead', 'Ruy', 'TX', [1000, 920, 80], { sent: 10, repl: 0.16, replColour: 'green', case: 900, target: 1000, status: 'Green' }),
  client('TortX', 'pay-per-lead', 'TortX', 'AZ', [2000, 1400, 600], { sent: 10, repl: 0.04, status: 'Green' }),
  client('Walker CA', 'performance', 'Walker CA', 'CA', [10000, 7000, 3000], { sent: 4, repl: 0.05, case: 1000, target: 1200, status: 'Green' }),
  client('Walker NW', 'performance', 'Walker NW', 'NW', [4000, 3000, 1000], { sent: 2, repl: 0.04, case: 900, target: 1200, status: 'Green' }),
  client('National Buyer', 'pay-per-lead', 'National Buyer', 'National', [500, 200, 300], { sent: 5, repl: 0.02, case: 700, target: 1100, status: 'Green' }),
  client('Sasooness AZ', 'hybrid', 'Sasooness AZ', 'AZ', [1000, 650, 350], { repl: 0.02, case: 800, target: 1000, status: 'Green' }),
  client('Sasooness WA', 'pay-per-lead', 'Sasooness WA', 'WA', [400, 200, 200], { sent: 5, repl: 0.03, case: 600, target: 900, status: 'Green' }),
  client('KM Law', 'retainer', 'KM Law', 'CA', [1350, 1000, 350], { repl: 'n/a', case: 'n/a', target: 'n/a', status: 'Green' }),
  client('Quiet Co', 'pay-per-lead', 'Quiet', 'CA', ['', '', ''], { status: 'Green' }),
  client('Paused Co', 'pay-per-lead', 'Paused', 'TX', [100, 50, 50], { status: 'Paused' }),
  client('Old Client', 'pay-per-lead', 'Old', '', [100, 50, 50], { status: 'Green' }),
];

const settingsRows = [
  ['Orange band (margin)', 0.15],
  ['Max replacement rate', 0.2],
  ['Orange replacement threshold', 0.15],
  [],
  ['client', 'state', 'target_cost_per_case', 'price_per_lead', 'price_per_case', 'notes'],
  ['Walker CA', 'CA', 1200, 210, 1900, ''],
  ['Walker NW', 'NW', 1200, 210, 1900, ''],
  ['Ruy', 'TX', 1000, 100, 1600, ''],
  ['Bryan', 'TX', 1200, 50, 1900, ''],
  ['Sasooness AZ', 'AZ', 1000, '', 1500, ''],
  ['Sasooness WA', 'WA', 900, 80, 1400, ''],
  ['National Buyer', 'National', 1100, 70, 1700, ''],
];

const loaded = '2026-12-01T17:00:00.000Z';
function raw(date, clientName, deal, sent, spend, revenue, returned) {
  return [date, clientName, deal, 'Lead Prosper', sent, sent, returned == null ? '' : returned, '', spend, 'Meta', '', revenue == null ? '' : revenue, '', loaded];
}
const RAW_HEAD = ['date', 'client', 'deal_type', 'source', 'leads_sent', 'leads_accepted', 'leads_returned', 'price_per_lead', 'spend', 'ad_platform', 'signed_cases', 'revenue_reported', 'notes', 'loaded_at'];
const rawRows = [
  RAW_HEAD,
  raw('2026-11-02', 'Walker CA', 'performance', 2, 2800, 4000, 0),
  raw('2026-11-30', 'Walker CA', 'performance', 2, 4200, 6000, 0),
  raw('2026-11-30', 'Walker NW', 'performance', 2, 3000, 4000, 0),
  raw('2026-11-30', 'Bryan', 'pay-per-lead', 10, 2000, '', 1),
  raw('2026-11-30', 'Ruy', 'pay-per-lead', 10, 920, '', 1),
  raw('2026-11-30', 'TortX', 'pay-per-lead', 10, 1400, '', 0),
  raw('2026-11-30', 'National Buyer', 'pay-per-lead', 5, 200, '', 0),
  raw('2026-11-30', 'Sasooness AZ', 'hybrid', 0, 650, '', 0),
  raw('2026-11-30', 'Sasooness WA', 'pay-per-lead', 5, 200, '', 0),
  raw('2026-11-30', 'KM Law', 'retainer', 0, 1000, '', ''),
];
const packRows = [
  ['Client', 'State', 'Pack size', 'Leads delivered', 'Leads remaining', '% delivered', 'Pace', 'Flag', 'Refund rate'],
  ['TortX', 'AZ', 100, 28, 72, 0.28, 'on pace', 'pack about to run out — 4 left', 0.04],
];

const now = Date.parse('2026-12-01T18:00:00Z');
const data = overview.build({ grid, settingsRows, rawRows, packRows }, now);
const mtd = data.periods.mtd;
const find = (state, key) => {
  const g = mtd.groups.find((x) => x.state === state);
  assert.ok(g, 'missing group ' + state);
  const c = g.clients.find((x) => x.key === key);
  assert.ok(c, 'missing ' + key + ' in ' + state);
  return c;
};

assert.strictEqual(data.yesterday, '2026-11-30');
assert.strictEqual(mtd.start, '2026-11-01');
assert.strictEqual(mtd.end, '2026-11-30');
assert.strictEqual(data.periods.wtd.start, data.periods.wtd.end, 'Nov 30 2026 is a Monday, so week to date is that day');
assert.strictEqual(data.periods.yesterday.start, '2026-11-30');
assert.strictEqual(data.settings.orangeBand, 0.15);
assert.strictEqual(data.settings.caseOrangeOfTarget, 0.85);
assert.ok(!('agency' in data), 'the page does not read a second sheet for an agency balance');

const bryan = find('TX', 'Bryan');
assert.strictEqual(bryan.status, 'red');
assert.strictEqual(bryan.profitColour, 'red');
assert.ok(bryan.profit < 0);
assert.strictEqual(bryan.caseLabel, 'Cost per signed case');

const ruy = find('TX', 'Ruy');
assert.strictEqual(ruy.replColour, 'green', 'Summary paint wins over a recomputed replacement colour');
assert.strictEqual(ruy.profitColour, 'orange');
assert.strictEqual(ruy.caseColour, 'orange', '900 is above 85% of the 1,000 target and not above the target');
assert.strictEqual(ruy.status, 'orange');

const tx = mtd.groups.find((g) => g.state === 'TX');
const txClients = tx.clients.filter((c) => c.key === 'Bryan' || c.key === 'Ruy');
const avg = (txClients[0].margin + txClients[1].margin) / 2;
assert.notStrictEqual(Math.round(tx.subtotal.margin * 1000), Math.round(avg * 1000));
assert.ok(Math.abs(tx.subtotal.margin - tx.subtotal.profit / tx.subtotal.revenue) < 1e-9);
assert.ok(tx.subtotal.leads.sent >= 20);

const tort = find('AZ', 'TortX');
assert.strictEqual(tort.status, 'grey');
assert.notStrictEqual(tort.status, 'green');
assert.strictEqual(tort.caseColour, 'grey');
assert.ok(tort.pack && /run out/i.test(tort.pack.flag));
assert.strictEqual(tort.caseLabel, 'Cost per signed case');

const walker = find('CA', 'Walker CA');
assert.strictEqual(walker.status, 'green');
assert.strictEqual(walker.caseLabel, 'Cost per QMVA');
assert.strictEqual(walker.caseColour, 'green');
assert.ok(Math.abs(walker.profit - 3000) < 1);

const km = find('CA', 'KM Law');
assert.strictEqual(km.status, 'green', 'n/a metrics are not missing data');
assert.ok(Math.abs(km.profit - 350) < 1);

const quiet = find('CA', 'Quiet');
assert.strictEqual(quiet.status, 'grey');
assert.strictEqual(quiet.profitColour, 'grey');
assert.ok(!mtd.byState.find((s) => s.state === 'CA').profit.toString().includes('Quiet'));
const caProfit = mtd.groups.find((g) => g.state === 'CA').subtotal.profit;
assert.ok(Math.abs(caProfit - (walker.profit + km.profit)) < 1, 'a client with no rows is not added as $0');

const nationwide = mtd.groups.find((g) => g.state === 'NW');
assert.strictEqual(nationwide.label, 'Nationwide');
assert.ok(nationwide.clients.some((c) => c.key === 'Walker NW'));
assert.ok(nationwide.clients.some((c) => c.key === 'National Buyer'));
assert.ok(!mtd.groups.some((g) => g.state === 'National'));

assert.ok(mtd.groups.some((g) => g.state === 'AZ' && g.clients.some((c) => c.name === 'Sasooness Law Group, APC')));
assert.ok(mtd.groups.some((g) => g.state === 'WA' && g.clients.some((c) => c.name === 'Sasooness Law Group, APC')));
assert.ok(!data.hidden.some((h) => /walker|ruy|bryan|tort|sasooness|km|national/i.test(h.client)));
assert.ok(data.hidden.some((h) => h.client === 'Paused Co'));
assert.ok(data.hidden.some((h) => h.client === 'Old Client'));
assert.ok(!JSON.stringify(mtd).includes('Paused Co'));

const yProfit = data.periods.yesterday.walkerPpl.profit;
const mProfit = data.periods.mtd.walkerPpl.profit;
assert.ok(mProfit > yProfit, 'month to date includes the earlier Walker day');
assert.ok(data.periods.yesterday.hasData && data.periods.mtd.hasData);

const fresh = overview.freshness(
  [{ source: 'Lead Prosper', loadedAt: '2026-12-01T17:00:00.000Z' }],
  Date.parse('2026-12-01T19:00:00Z'),
  '2026-11-30',
);
assert.strictEqual(fresh.colour, 'orange', 'after 10:15 AM PT, yesterday is orange until a load lands past that run');
assert.strictEqual(data.freshness.colour, 'green');

const bare = overview.build({
  grid: [
    row(['Data through', '2026-11-30']),
    row(['Period start', '2026-11-01']),
    row(HEAD),
    client('Only', 'pay-per-lead', 'Only', 'TX', [1000, 900, 100], { sent: 10, repl: 0.01, case: 100, target: 500, status: 'Green' }),
  ],
  settingsRows: [['Max replacement rate', 0.2], ['Orange replacement threshold', 0.15]],
  rawRows: [RAW_HEAD, raw('2026-11-30', 'Only', 'pay-per-lead', 10, 900, '', 0)],
  packRows: [],
}, now);
const only = bare.periods.mtd.groups[0].clients[0];
assert.strictEqual(only.profitColour, 'grey', 'no Settings orange band means no invented 15% cutoff');
assert.strictEqual(only.status, 'grey');
assert.notStrictEqual(only.status, 'green');

assert.strictEqual(auth.canSeeOverview({ username: 'jaypro' }), true);
assert.strictEqual(auth.canSeeOverview({ username: 'jaypro@loudrmedia.com' }), true);
assert.strictEqual(auth.canSeeOverview({ username: 'mark' }), true);
assert.strictEqual(auth.canSeeOverview({ username: 'brandon' }), false);
assert.strictEqual(auth.canSeeOverview({ username: 'nichole' }), false);
assert.strictEqual(auth.canSeeOverview(null), false);
assert.strictEqual(auth.canSeeOverview({ name: 'Jay Pro' }), false);

const banned = /account number|accounts receivable|\bAR\b|bank cash|routing number/i;
assert.ok(!banned.test(JSON.stringify(data)));

module.exports = { data, now };

if (require.main === module) {
console.log('overview-check: ok');
console.log('MTD profit', Math.round(mtd.total.profit), 'margin', mtd.total.margin && (mtd.total.margin * 100).toFixed(1) + '%');
console.log('groups', mtd.groups.map((g) => g.label + ' ' + g.clients.map((c) => c.key + ':' + c.status).join(', ')).join(' | '));
}
