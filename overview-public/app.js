(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US');
  const moneyExact = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (n) => (n * 100).toFixed(1) + '%';
  const int = (n) => Math.round(n).toLocaleString('en-US');
  const shortDate = (iso) => (iso ? Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10)) : '');
  const longDate = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const ptTime = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT' : '');
  const ptClock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }) : '');
  const quiet = (why) => '<span class="ov-quiet" title="' + esc(why || 'No data') + '">No data</span>';
  const dash = (why) => '<span class="ov-muted" title="' + esc(why || '') + '">—</span>';

  const WORD = { green: 'On track', orange: 'At risk', red: 'Off track', grey: 'No data' };
  const PERIOD_KEYS = ['yesterday', 'wtd', 'mtd'];

  let data = null;
  let statusFilter = null;
  let showAll = false;
  let breakdownOpen = false;
  const collapsed = new Set();
  const details = [];

  function clickable(text, spec, title) {
    details.push(spec);
    return '<span class="ov-click" data-d="' + (details.length - 1) + '" title="' + esc(title || 'Show the rows behind this number') + '">' + text + '</span>';
  }
  const M = () => data.periods.mtd;
  const rangeText = (p) => (p.start === p.end ? longDate(p.start) : longDate(p.start) + ' – ' + longDate(p.end));
  const rowsSpec = (period, title, filt) => {
    const p = data.periods[period];
    return { kind: 'rows', title: title + ' · ' + rangeText(p), start: p.start, end: p.end, ...filt };
  };
  const fullName = (c) => c.name + (c.line ? ' · ' + c.line : '');
  const periodLabel = (key) => {
    const p = data.periods[key];
    if (key === 'yesterday') return p.end === data.yesterday ? 'Yesterday' : shortDate(p.end);
    if (key === 'wtd') return 'Week to date';
    return 'Month to date';
  };
  const periodHint = (key) => {
    const p = data.periods[key];
    if (key === 'wtd') return 'Monday ' + shortDate(p.start) + ' through ' + shortDate(p.end);
    if (key === 'mtd') return longDate(p.start) + ' – ' + longDate(p.end);
    return longDate(p.end);
  };
  const colCount = () => (showAll ? 10 : 5);

  function moneyFigure(period, bucket, label, filt) {
    const p = data.periods[period];
    if (!p.hasData || !bucket) return quiet('No rows in this range');
    if (filt && filt.group && bucket.revenue === 0 && bucket.cost === 0 && bucket.profit === 0 && p.hasData) {
      return clickable(money(0), rowsSpec(period, label, filt), moneyExact(0));
    }
    if (!p.hasData) return quiet('No rows in this range');
    return clickable(money(bucket.profit), rowsSpec(period, label, filt), moneyExact(bucket.profit) + ' · ' + periodHint(period));
  }

  // ---------------------------------------------------------------- top
  function renderFresh() {
    const f = data.freshness;
    $('#fresh-dot').className = 'ov-dot ' + (f.colour || 'grey');
    let text = 'Updated';
    if (f.colour === 'red') text = f.reason ? 'Stale' : 'Stale';
    else if (f.colour === 'orange') text = 'Not restated';
    else if (f.latest) text = 'Updated ' + ptClock(f.latest);
    $('#fresh-text').textContent = text;
    $('#fresh-pill').title = f.reason || 'All sources are current. Click for each source.';
  }

  function renderKpis() {
    const mtd = M();
    const y = data.periods.yesterday;
    const profit = mtd.hasData
      ? '<div class="ov-kpi-value">' + clickable(money(mtd.total.profit), rowsSpec('mtd', 'Month to date profit', {}), moneyExact(mtd.total.profit)) + '</div>'
      : '<div class="ov-kpi-value">' + quiet('No rows in this range') + '</div>';
    const margin = !mtd.hasData || mtd.total.margin == null
      ? '<div class="ov-kpi-value">' + quiet(mtd.hasData ? 'No revenue in this range' : 'No rows in this range') + '</div>'
      : '<div class="ov-kpi-value">' + clickable(pct(mtd.total.margin), rowsSpec('mtd', 'Month to date margin', {}), moneyExact(mtd.total.profit) + ' profit ÷ ' + moneyExact(mtd.total.revenue) + ' revenue') + '</div>';
    const yday = y.hasData
      ? '<div class="ov-kpi-value">' + clickable(money(y.total.profit), rowsSpec('yesterday', periodLabel('yesterday') + ' profit', {}), moneyExact(y.total.profit) + ' · ' + periodHint('yesterday')) + '</div>'
      : '<div class="ov-kpi-value">' + quiet('No rows in this range') + '</div>';
    const sc = mtd.statusCounts;
    const dots = ['green', 'orange', 'red', 'grey'].map((c) =>
      clickable('<span class="ov-dot ' + c + '"></span>' + sc[c], { kind: 'filter', colour: c }, WORD[c])).join('');
    $('#kpis').innerHTML =
      '<div class="ov-kpi"><div class="ov-kpi-label">Month to date profit</div>' + profit +
      '<button type="button" class="ov-textbtn" data-breakdown="1">' + (breakdownOpen ? 'Hide breakdown' : 'Breakdown') + '</button></div>' +
      '<div class="ov-kpi"><div class="ov-kpi-label">Month to date margin</div>' + margin + '</div>' +
      '<div class="ov-kpi"><div class="ov-kpi-label">' + esc(periodLabel('yesterday')) + ' profit</div>' + yday + '</div>' +
      '<div class="ov-kpi"><div class="ov-kpi-label">Clients</div><div class="ov-health">' + dots + '</div></div>';
  }

  function renderBreakdown() {
    const el = $('#breakdown');
    el.hidden = !breakdownOpen;
    if (!breakdownOpen) { el.innerHTML = ''; return; }
    const splits = [
      ['Walker PPL', 'walkerPpl', { group: 'walkerPpl' }, 'Walker pay-per-lead'],
      ['Agency fee', 'walkerAgency', { group: 'walkerAgency' }, 'Walker agency fee, 35% of WAGENCY'],
      ['Non-Walker', 'other', { group: 'other' }, 'Every client that is not Walker'],
    ].map(([label, key, filt, hint]) => '<tr><td title="' + esc(hint) + '">' + label + '</td>' +
      PERIOD_KEYS.map((pk) => '<td>' + moneyFigure(pk, data.periods[pk][key], label, filt) + '</td>').join('') + '</tr>').join('');
    const names = [];
    for (const s of M().byState || []) if (s.state !== 'Unmapped' && !names.includes(s.state)) names.push(s.state);
    const states = names.map((state) => {
      const sample = (M().byState || []).find((s) => s.state === state) || {};
      const label = state === 'NW' ? 'Nationwide' : (sample.label || state);
      const cells = PERIOD_KEYS.map((key) => {
        const s = (data.periods[key].byState || []).find((x) => x.state === state);
        if (!s || !s.hasData) return '<td>' + quiet('No rows') + '</td>';
        return '<td>' + clickable(money(s.profit), rowsSpec(key, label + ' profit', { states: [state] }), moneyExact(s.profit)) + '</td>';
      }).join('');
      return '<tr><td>' + esc(label) + '</td>' + cells + '</tr>';
    }).join('');
    const head = '<tr><th></th>' + PERIOD_KEYS.map((k) => '<th title="' + esc(periodHint(k)) + '">' + esc(periodLabel(k)) + '</th>').join('') + '</tr>';
    el.innerHTML = '<table class="ov-mini"><thead>' + head + '</thead><tbody>' + splits +
      '<tr class="ov-mini-gap"><td colspan="4">By state</td></tr>' + states + '</tbody></table>';
  }

  // ---------------------------------------------------------------- table
  function shortName(c) {
    const k = String(c.key || '').toLowerCase();
    if (k === 'walker ca') return 'Walker CA';
    if (k === 'walker nw') return 'Walker NW';
    if (k === 'walker agency') return 'Walker Agency';
    if (k.startsWith('sasooness')) return 'Sasooness';
    if (/^km/.test(k)) return 'KM Law';
    if (k.includes('bryan')) return 'Bryan Rodriguez';
    if (k.includes('ruy')) return 'Ruy Mireles';
    if (k.startsWith('b2b')) return 'B2B';
    return c.sheetName || c.name;
  }
  const td = (inner, title) => '<td class="num"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + inner + '</td>';
  const summable = (c) => c.rows > 0 && !c.revenueMissing;

  function subtotalOf(clients) {
    const summed = clients.filter(summable);
    const revenue = summed.reduce((a, c) => a + c.revenue, 0);
    const profit = summed.reduce((a, c) => a + c.profit, 0);
    const withLeads = clients.filter((c) => c.leads);
    return {
      revenue, profit, hasData: summed.length > 0,
      margin: revenue > 0 ? profit / revenue : null,
      incomplete: clients.some((c) => c.revenueMissing),
      leads: withLeads.length ? { sent: withLeads.reduce((a, c) => a + c.leads.sent, 0), accepted: withLeads.reduce((a, c) => a + c.leads.accepted, 0) } : null,
    };
  }

  function na(applies, why) {
    return applies === false ? dash('Not part of this deal') : quiet(why || 'No data');
  }

  function costCell(c) {
    const spec = (what) => rowsSpec('mtd', fullName(c) + ' · ' + what, { clients: [c.key] });
    const label = c.caseLabel || 'Cost per signed case';
    if (c.caseApplies === false) return td(dash('Not part of this deal'), label);
    if (c.costPerCase == null) return td(quiet(c.caseNote || 'No data'), label);
    const word = c.caseColour === 'red' ? 'Above target' : c.caseColour === 'orange' ? 'Above the orange line of target' : c.caseColour === 'green' ? 'Within target' : (c.targetNote || 'No target');
    const tgt = c.target == null ? quiet(c.targetNote || 'No target') : clickable(money(c.target), spec('Target cost per case'), word);
    return td(clickable(money(c.costPerCase), spec(label), label) + '<span class="ov-slash">/</span>' + tgt, label + ' versus target. ' + word);
  }

  function extraCells(c) {
    if (!showAll) return '';
    const spec = (what) => rowsSpec('mtd', fullName(c) + ' · ' + what, { clients: [c.key] });
    const ppl = c.profitPerLead == null ? td(na(c.pplApplies, 'No leads in this range'))
      : td(clickable(money(c.profitPerLead), spec('Profit per lead'), moneyExact(c.profitPerLead)));
    const cpl = c.costPerLead == null ? td(na(c.cplApplies, 'No leads in this range'))
      : td(clickable(money(c.costPerLead), spec('Cost per lead')) + '<span class="ov-slash">/</span>' +
        (c.pricePerLead == null ? dash('No price per lead') : clickable(money(c.pricePerLead), spec('Price per lead'))), 'Cost per lead versus price per lead');
    const repl = c.replacement == null ? td(na(c.replApplies, c.replNote || 'No data'))
      : td(clickable(pct(c.replacement), spec('Replacement'), c.replSource || 'Replacement rate'));
    const leads = c.leads ? td(clickable(int(c.leads.sent) + ' / ' + int(c.leads.accepted), spec('Leads'), 'Leads sent / accepted')) : td(quiet('Leads are not in raw_current'));
    return ppl + cpl + repl + leads + packCell(c);
  }

  function packCell(c) {
    if (!c.isPack) return td(dash('Not a lead pack'));
    if (!c.pack) return td(quiet('No pack row on from_mark_ppl'));
    const p = c.pack;
    let pace = '';
    if (p.delivered != null && p.packSize != null) pace = int(p.delivered) + '/' + int(p.packSize);
    else if (p.pctDelivered != null) pace = pct(p.pctDelivered);
    else if (p.pace) pace = esc(p.pace);
    else return td(quiet('Pack row has no delivered count or pace'));
    const flag = String(p.flag || '').trim();
    const runningOut = /pack about to run out|run(?:ning)?\s*out|almost out|low remaining/i.test(flag);
    const rest = flag.replace(/pack about to run out/ig, '').replace(/^[\s—\-:,]+/, '').trim();
    const note = (runningOut ? 'Pack about to run out' : '') + (rest ? (runningOut ? ' · ' : '') + rest : '') + (p.pace && pace !== p.pace ? (flag || runningOut ? ' · ' : '') + p.pace : '');
    return td(pace + (note ? '<div class="ov-packline">' + esc(note) + '</div>' : ''), 'Delivery pace');
  }

  function renderTable() {
    const extraHead = showAll ? '<th class="num">Profit / lead</th><th class="num">Cost / lead</th><th class="num">Replacement</th><th class="num">Leads</th><th class="num">Pack</th>' : '';
    $('#client-head').innerHTML = '<tr><th class="ov-client">Client</th><th class="ov-dotcol" aria-label="Status"></th><th class="num">Profit</th><th class="num">Margin</th><th class="num">Cost vs target</th>' + extraHead + '</tr>';
    document.querySelector('.ov-table').classList.toggle('is-full', showAll);
    $('#cols-btn').textContent = showAll ? 'Hide extra columns' : 'Show all columns';

    const groupsAll = M().groups;
    let html = '';
    const span = colCount();
    if (statusFilter) {
      const n = groupsAll.reduce((a, g) => a + g.clients.filter((c) => c.status === statusFilter).length, 0);
      html += '<tr class="ov-filter"><td colspan="' + span + '">' + n + ' ' + WORD[statusFilter].toLowerCase() +
        ' · <span class="ov-click" data-clear-filter="1">Clear</span></td></tr>';
    }
    for (const g of groupsAll) {
      const shown = statusFilter ? g.clients.filter((c) => c.status === statusFilter) : g.clients;
      if (!shown.length) continue;
      const s = subtotalOf(shown);
      const keys = shown.map((c) => c.key);
      const spec = (what) => rowsSpec('mtd', g.label + ' · ' + what, { clients: keys });
      const open = !collapsed.has(g.state);
      const profitBit = s.hasData ? clickable(money(s.profit), spec('Profit'), moneyExact(s.profit)) : quiet('No priced rows');
      const marginBit = s.margin == null ? dash('No revenue in this state') : clickable(pct(s.margin), spec('Margin'), 'Margin recomputed from the summed dollars');
      const leadsBit = s.leads ? clickable(int(s.leads.sent) + ' / ' + int(s.leads.accepted), spec('Leads'), 'Sum of leads sent and accepted') : dash('No leads');
      const extra = showAll ? '<td></td><td></td><td></td>' + td(leadsBit) + '<td></td>' : '';
      html += '<tr class="ov-state"><td class="ov-client"><button type="button" class="ov-state-btn" data-toggle-state="' + esc(g.state) + '">' +
        '<span class="ov-chev' + (open ? ' is-open' : '') + '"></span>' + esc(g.label) +
        (s.incomplete ? ' <span class="ov-quiet">incomplete</span>' : '') + '</button></td><td></td>' +
        td(profitBit, 'State total') + td(marginBit) + '<td></td>' + extra + '</tr>';
      if (!open) continue;
      for (const c of shown) {
        const name = '<td class="ov-client"><div class="ov-name" title="' + esc(fullName(c)) + '">' +
          (c.href ? '<a href="' + esc(c.href) + '">' + esc(shortName(c)) + '</a>' : esc(shortName(c))) + '</div></td>';
        const dot = '<td class="ov-dotcol"><span class="ov-dot ' + c.status + '" title="' + esc((c.statusNote || WORD[c.status])) + '" aria-label="' + esc(WORD[c.status]) + '"></span></td>';
        const noMoney = !c.rows || c.revenueMissing;
        const profit = noMoney
          ? td(quiet(c.revenueMissing ? 'Revenue missing for this range' : 'No rows in this range'))
          : td(clickable(money(c.profit), rowsSpec('mtd', fullName(c) + ' · Profit', { clients: [c.key] }), moneyExact(c.profit)));
        const margin = c.margin == null
          ? td(quiet('No revenue in this range'))
          : td(clickable(pct(c.margin), rowsSpec('mtd', fullName(c) + ' · Margin', { clients: [c.key] })));
        html += '<tr class="ov-row">' + name + dot + profit + margin + costCell(c) + extraCells(c) + '</tr>';
      }
    }
    $('#client-body').innerHTML = html || '<tr><td class="ov-quiet" colspan="' + span + '">No active clients in this range.</td></tr>';
  }

  function renderLegend() {
    $('#legend').textContent = 'The dot is the client’s worst metric. Grey means something is missing. Walker cost is per QMVA. Pack cost is per signed case. Click a number for its rows.';
  }

  function renderNotices() {
    let html = '';
    if (data.error) html += '<div class="ov-notice">Can’t reach the sheet right now. Showing the last good read' + (data.lastGoodAt ? ' from ' + ptTime(data.lastGoodAt) : '') + '.</div>';
    if (data.checks && data.checks.length) {
      html += '<details class="ov-notice"><summary>Summary and raw_current disagree on ' + data.checks.length + ' number' + (data.checks.length > 1 ? 's' : '') + '</summary><ul>' +
        data.checks.map((c) => '<li>' + esc(c.client) + ' — ' + esc(c.metric) + ': Summary ' + moneyExact(c.summary) + ', raw_current ' + moneyExact(c.raw) + '</li>').join('') + '</ul></details>';
    }
    if (data.warnings && data.warnings.length) {
      html += '<details class="ov-notice"><summary>' + data.warnings.length + ' sheet note' + (data.warnings.length > 1 ? 's' : '') + '</summary><ul>' +
        data.warnings.map((w) => '<li>' + esc(w) + '</li>').join('') + '</ul></details>';
    }
    $('#notices').innerHTML = html;
  }

  // ---------------------------------------------------------------- drawer
  function openDrawer(title, sub, body) {
    $('#drawer-title').textContent = title;
    $('#drawer-sub').textContent = sub || '';
    $('#drawer-body').innerHTML = body;
    $('#drawer').classList.add('is-open');
    $('#scrim').classList.add('is-open');
    $('#drawer').setAttribute('aria-hidden', 'false');
  }
  function closeDrawer() {
    $('#drawer').classList.remove('is-open');
    $('#scrim').classList.remove('is-open');
    $('#drawer').setAttribute('aria-hidden', 'true');
  }
  function rowsDetail(spec) {
    const rows = data.detail.filter((r) => r.date >= spec.start && r.date <= spec.end &&
      (!spec.group || r.group === spec.group) && (!spec.clients || spec.clients.includes(r.client)) && (!spec.states || spec.states.includes(r.state)));
    if (!rows.length) return '<p class="ov-quiet">No raw_current rows for this selection.</p>';
    const byClient = new Map();
    for (const r of rows) { if (!byClient.has(r.name)) byClient.set(r.name, []); byClient.get(r.name).push(r); }
    const tot = (rs) => rs.reduce((a, r) => ({ sent: a.sent + r.sent, acc: a.acc + r.accepted, ret: r.returned == null ? a.ret : (a.ret || 0) + r.returned, cost: a.cost + r.cost, rev: a.rev + r.revenue, profit: a.profit + r.profit }), { sent: 0, acc: 0, ret: null, cost: 0, rev: 0, profit: 0 });
    const line = (c, label, t, extra) => '<tr class="' + c + '"><td>' + label + '</td><td class="num">' + int(t.sent) + ' / ' + int(t.acc) + '</td><td class="num">' + (t.ret == null ? quiet('Returns not reported') : int(t.ret)) + '</td><td class="num">' + moneyExact(t.cost) + '</td><td class="num">' + moneyExact(t.rev) + '</td><td class="num">' + moneyExact(t.profit) + '</td><td>' + (extra || '') + '</td></tr>';
    let html = '<table><thead><tr><th>Client / day / source</th><th class="num">Sent / accepted</th><th class="num">Returned</th><th class="num">Cost</th><th class="num">Revenue</th><th class="num">Profit</th><th>Loaded</th></tr></thead><tbody>';
    html += line('', 'Total', tot(rows), '');
    for (const [name, rs] of [...byClient.entries()].sort()) {
      html += line('ov-d-client', esc(name), tot(rs), '<span class="ov-muted">' + esc(rs[0].rule) + '</span>');
      const byDay = new Map();
      for (const r of rs) { if (!byDay.has(r.date)) byDay.set(r.date, []); byDay.get(r.date).push(r); }
      for (const [day, ds] of [...byDay.entries()].sort().reverse()) {
        html += line('', shortDate(day) + ' ' + new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }), tot(ds), '');
        for (const r of ds) html += line('ov-d-src', esc(r.source) + (r.platform ? ' · ' + esc(r.platform) : ''), { sent: r.sent, acc: r.accepted, ret: r.returned, cost: r.cost, rev: r.revenue, profit: r.profit }, '<span class="ov-muted">' + esc(r.loadedAt ? ptTime(r.loadedAt) : '') + '</span>');
      }
    }
    return html + '</tbody></table>';
  }
  function showDetail(spec) {
    if (!spec) return;
    if (spec.kind === 'rows') return openDrawer(spec.title, 'Client, then day, then source. Pacific time.', rowsDetail(spec));
    if (spec.kind === 'filter') {
      statusFilter = spec.colour;
      collapsed.clear();
      render();
      const table = document.querySelector('.ov-table');
      if (table) table.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (spec.kind === 'status') {
      const list = M().groups.flatMap((g) => g.clients.map((c) => ({ ...c, groupLabel: g.label })));
      return openDrawer('Clients', 'Month to date', list.length
        ? '<table><tbody>' + list.map((c) => '<tr><td><span class="ov-dot ' + c.status + '"></span> ' + clickable(esc(fullName(c)), rowsSpec('mtd', fullName(c), { clients: [c.key] })) + '</td><td class="ov-muted">' + esc(c.groupLabel) + '</td><td class="ov-muted">' + esc(c.statusNote || WORD[c.status]) + '</td></tr>').join('') + '</tbody></table>'
        : '<p class="ov-quiet">None.</p>');
    }
    if (spec.kind === 'fresh') {
      const f = data.freshness;
      return openDrawer('Data freshness', 'Red after 24 hours. Orange after 10:15 AM PT if yesterday has not been restated (' + ptTime(f.lastRun) + ').',
        '<table><thead><tr><th>Source</th><th>Last loaded</th><th class="num">Age</th></tr></thead><tbody>' +
        (f.summaryThrough ? '<tr><td>Summary</td><td>Through ' + longDate(f.summaryThrough) + '</td><td class="num"></td></tr>' : '') +
        (f.sources || []).map((s) => '<tr><td>' + esc(s.source) + '</td><td>' + ptTime(s.loadedAt) + '</td><td class="num">' + (s.ageHours >= 48 ? (s.ageHours / 24).toFixed(1) + ' days' : Math.round(s.ageHours) + 'h') + '</td></tr>').join('') + '</tbody></table>');
    }
  }

  function render() {
    details.length = 0;
    const p = M();
    const behind = p.end === data.yesterday ? '' : ' Sheet through ' + longDate(p.end) + '.';
    $('#range').textContent = rangeText(p) + ', Pacific time.' + behind;
    renderNotices();
    renderFresh();
    renderKpis();
    renderBreakdown();
    renderTable();
    renderLegend();
  }

  function load(force) {
    const btn = $('#refresh-btn');
    if (btn) btn.classList.toggle('is-spinning', !!force);
    if (!data) $('#fresh-text').textContent = force ? 'Reading' : 'Checking';
    fetch('/overview-api/' + (force ? 'refresh' : 'data'), { method: force ? 'POST' : 'GET', cache: 'no-store' })
      .then((r) => { if (r.status === 403) { location.href = '/'; throw new Error('forbidden'); } return r.json(); })
      .then((d) => {
        if (btn) btn.classList.remove('is-spinning');
        if (d.loading) { $('#fresh-text').textContent = 'Reading'; setTimeout(load, 4000); return; }
        if (!d.periods) { $('#fresh-text').textContent = 'Sheet unavailable'; $('#notices').innerHTML = '<div class="ov-notice">' + esc(d.error || 'No data') + '</div>'; return; }
        data = d;
        render();
      })
      .catch(() => { if (btn) btn.classList.remove('is-spinning'); });
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-filter]')) { statusFilter = null; render(); return; }
    if (e.target.closest('[data-breakdown]')) { breakdownOpen = !breakdownOpen; render(); return; }
    if (e.target.closest('[data-show-all]')) { showAll = !showAll; render(); return; }
    const tog = e.target.closest('[data-toggle-state]');
    if (tog) {
      const s = tog.getAttribute('data-toggle-state');
      if (collapsed.has(s)) collapsed.delete(s); else collapsed.add(s);
      render();
      return;
    }
    if (e.target.closest('#fresh-pill')) { if (data) showDetail({ kind: 'fresh' }); return; }
    const d = e.target.closest('[data-d]');
    if (d) showDetail(details[Number(d.dataset.d)]);
  });
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  $('#refresh-btn').addEventListener('click', () => load(true));
  load();
  setInterval(load, 5 * 60 * 1000);
})();
