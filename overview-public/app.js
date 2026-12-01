(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US');
  const moneyExact = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (n) => (n * 100).toFixed(1) + '%';
  const pctWhole = (n) => Math.round(n * 100) + '%';
  const int = (n) => Math.round(n).toLocaleString('en-US');
  const shortDate = (iso) => (iso ? Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10)) : '');
  const longDate = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const ptTime = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT' : '');
  const ptClock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }) : '');
  const cls = (c) => (c ? 'c-' + c : '');
  const nd = (why) => '<span class="ov-nd" title="' + esc(why || 'No data') + '">No data</span>';
  const dash = (why) => '<span class="ov-muted" title="' + esc(why || '') + '">—</span>';

  const WORD = { green: 'On Track', orange: 'At Risk', red: 'Off Track', grey: 'No data' };
  const PERIOD_KEYS = ['yesterday', 'wtd', 'mtd'];

  let data = null;
  let statusFilter = null;
  const details = [];

  function clickable(text, spec, extraCls, title) {
    details.push(spec);
    return '<span class="ov-click ' + (extraCls || '') + '" data-d="' + (details.length - 1) + '" title="' + esc(title || 'Show the rows behind this number') + '">' + text + '</span>';
  }
  const M = () => data.periods.mtd;
  const rangeText = (p) => (p.start === p.end ? longDate(p.start) : longDate(p.start) + ' – ' + longDate(p.end)) + ', ' + p.end.slice(0, 4);
  const rowsSpec = (period, title, filt) => {
    const p = data.periods[period];
    return { kind: 'rows', title: title + ' · ' + rangeText(p), start: p.start, end: p.end, ...filt };
  };
  const fullName = (c) => c.name + (c.line ? ' · ' + c.line : '');
  const band = () => data.settings.orangeBand;
  const profitTone = (t, hasData) => {
    if (!hasData) return 'grey';
    if (t.profit < 0) return 'red';
    if (t.margin == null || band() == null) return 'grey';
    return t.margin < band() ? 'orange' : 'green';
  };
  const periodLabel = (key) => {
    const p = data.periods[key];
    if (key === 'yesterday') return p.end === data.yesterday ? 'Yesterday' : shortDate(p.end);
    if (key === 'wtd') return 'WTD';
    return 'MTD';
  };
  const periodHint = (key) => {
    const p = data.periods[key];
    if (key === 'wtd') return 'Monday ' + shortDate(p.start) + ' through ' + shortDate(p.end);
    if (key === 'mtd') return longDate(p.start) + ' – ' + longDate(p.end);
    return longDate(p.end);
  };

  function figure(period, bucket, label, filt) {
    const p = data.periods[period];
    if (!p.hasData) return nd('No rows in raw_current for ' + periodLabel(period).toLowerCase());
    const tone = profitTone(bucket, true);
    const shown = money(bucket.profit);
    return clickable(shown, rowsSpec(period, label, filt), cls(tone === 'grey' ? '' : tone), moneyExact(bucket.profit));
  }

  // ---------------------------------------------------------------- cards
  function renderCards() {
    const mtd = M();
    const tone = profitTone(mtd.total, mtd.hasData);
    const heroes = PERIOD_KEYS.map((key) => {
      const p = data.periods[key];
      const body = p.hasData
        ? clickable(money(p.total.profit), rowsSpec(key, periodLabel(key) + ' profit', {}), 'ov-hero-v ' + cls(profitTone(p.total, true) === 'grey' ? '' : profitTone(p.total, true)), moneyExact(p.total.profit) + ' · ' + periodHint(key))
        : '<div class="ov-hero-v">' + nd('No rows in raw_current for this range') + '</div>';
      return '<div><div class="ov-hero-k" title="' + esc(periodHint(key)) + '">' + periodLabel(key) + '</div>' + body + '</div>';
    }).join('');
    const splits = [
      ['Walker PPL', 'walkerPpl', { group: 'walkerPpl' }, 'Walker pay-per-lead'],
      ['Agency fee', 'walkerAgency', { group: 'walkerAgency' }, 'Walker agency fee, 35% of WAGENCY'],
      ['Non-Walker', 'other', { group: 'other' }, 'Every client that is not Walker'],
    ].map(([label, key, filt, hint]) => '<tr><td title="' + esc(hint) + '">' + label + '</td>' +
      PERIOD_KEYS.map((pk) => '<td>' + figure(pk, data.periods[pk][key], label, filt) + '</td>').join('') + '</tr>').join('');
    const stateNames = [];
    for (const s of M().byState || []) if (s.state !== 'Unmapped' && !stateNames.includes(s.state)) stateNames.push(s.state);
    const stateRows = stateNames.map((state) => {
      const sample = M().byState.find((s) => s.state === state);
      const label = state === 'NW' ? 'Nationwide' : (sample.label || state);
      const cells = PERIOD_KEYS.map((key) => {
        const s = (data.periods[key].byState || []).find((x) => x.state === state);
        if (!s || !s.hasData) return '<td>' + nd('No rows') + '</td>';
        const toneBit = profitTone(s, true);
        return '<td>' + clickable(money(s.profit), rowsSpec(key, label + ' profit', { states: [state] }), cls(toneBit === 'grey' ? '' : toneBit), moneyExact(s.profit)) + '</td>';
      }).join('');
      return '<tr><td>' + esc(label) + '</td>' + cells + '</tr>';
    }).join('');
    const head = '<tr><th></th>' + PERIOD_KEYS.map((k) => '<th title="' + esc(periodHint(k)) + '">' + periodLabel(k) + '</th>').join('') + '</tr>';
    const profit = '<article class="ov-card ov-profit tone-' + tone + '"><div class="ov-card-head"><h2><span class="ov-dot ' + tone + '"></span>Profit</h2>' +
      '<div class="ov-view">' + clickable('View details ›', rowsSpec('mtd', 'Profit · all clients', {})) + '</div></div>' +
      '<div class="ov-hero-row">' + heroes + '</div>' +
      '<table class="ov-mini"><thead>' + head + '</thead><tbody>' + splits +
      '<tr class="ov-mini-label"><td colspan="4">By state</td></tr>' + stateRows + '</tbody></table></article>';

    const mt = mtd.total;
    const marginBody = !mtd.hasData || mt.margin == null
      ? '<div class="ov-big">' + nd(mtd.hasData ? 'No revenue in this range' : 'No rows in this range') + '</div>'
      : '<div class="ov-big ' + cls(tone) + '">' + clickable(pct(mt.margin), rowsSpec('mtd', 'Margin', {}), '', moneyExact(mt.profit) + ' profit ÷ ' + moneyExact(mt.revenue) + ' revenue') + '</div>';
    const margin = '<article class="ov-card tone-' + tone + '"><div class="ov-card-head"><h2><span class="ov-dot ' + tone + '"></span>Margin</h2></div>' +
      marginBody + '<div class="ov-sub">Month to date' + (mtd.hasData && mt.margin != null ? ' · ' + money(mt.profit) + ' profit ÷ ' + money(mt.revenue) + ' revenue' : '') + '</div>' +
      '<div class="ov-view">' + clickable('View details ›', rowsSpec('mtd', 'Margin · all clients', {})) + '</div></article>';

    const sc = mtd.statusCounts;
    const counts = ['green', 'orange', 'red', 'grey'].map((c) =>
      clickable('<b>' + sc[c] + '</b> ' + WORD[c].toLowerCase(), { kind: 'filter', colour: c }, 'ov-count b-' + c)).join('');
    const status = '<article class="ov-card"><div class="ov-card-head"><h2>Client status</h2></div><div class="ov-counts">' + counts + '</div>' +
      '<div class="ov-sub">A client takes the colour of its worst metric. Grey means something is missing.</div>' +
      '<div class="ov-view">' + clickable('View details ›', { kind: 'status', title: 'Client status' }) + '</div></article>';

    const f = data.freshness;
    const freshTitle = f.colour === 'green'
      ? 'All sources updated' + (f.latest ? ' ' + ptClock(f.latest) : '')
      : (f.colour === 'orange' ? 'Yesterday not restated' : 'Stale');
    const fresh = '<article class="ov-card tone-' + f.colour + '"><div class="ov-card-head"><h2><span class="ov-dot ' + f.colour + '"></span>Data freshness</h2></div>' +
      '<div class="ov-big ' + cls(f.colour) + '" style="font-size:18px;letter-spacing:0;line-height:1.3">' +
      clickable(esc(freshTitle), { kind: 'fresh', title: 'Data freshness' }) + '</div>' +
      (f.colour !== 'green' && f.reason ? '<div class="ov-sub">' + esc(f.reason) + '</div>' : '<div class="ov-sub">Red after 24 hours. Orange after 10:15 AM PT if yesterday has not been restated.</div>') +
      '<div class="ov-view">' + clickable('View details ›', { kind: 'fresh', title: 'Data freshness' }) + '</div></article>';

    $('#cards').innerHTML = profit + margin + status + fresh;
  }

  // ---------------------------------------------------------------- table (always month to date)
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
  const stateCode = (s) => (s === 'NW' ? 'NW' : s === 'Multi' ? 'Multi' : s);
  const td = (inner, c, title) => '<td class="num ' + (c || '') + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + inner + '</td>';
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

  function clientCells(c, multiState) {
    const spec = (what) => rowsSpec('mtd', fullName(c) + ' · ' + what, { clients: [c.key] });
    const base = shortName(c);
    const code = stateCode(c.state);
    const label = multiState.has(c.name) && base !== code && !base.endsWith(' ' + code) && !base.endsWith(code) ? base + ' · ' + code : base;
    const tag = multiState.has(c.name) ? '<span class="ov-tag">multi-state</span>' : '';
    const nameLink = c.href ? '<a href="' + esc(c.href) + '">' + esc(label) + '</a>' : esc(label);
    const name = '<td class="ov-client" title="' + esc(fullName(c)) + '"><div class="ov-name">' + nameLink + '</div>' +
      (c.line ? '<div class="ov-line"><span>' + esc(c.line) + '</span>' + tag + '</div>' : (tag ? '<div class="ov-line">' + tag + '</div>' : '')) + '</td>';
    const status = '<td class="ov-status" title="' + esc(c.statusNote || WORD[c.status]) + '"><span class="ov-status-pill b-' + c.status + '"><span class="ov-dot ' + c.status + '"></span>' + WORD[c.status] + '</span></td>';

    const noMoney = !c.rows || c.revenueMissing;
    const profit = noMoney
      ? td(nd(c.revenueMissing ? 'Revenue missing for this range' : 'No rows in this range'))
      : td(clickable(money(c.profit), spec('Profit'), '', moneyExact(c.profit)), cls(c.profitColour === 'grey' ? '' : c.profitColour));
    const margin = c.margin == null ? td(nd(c.revenue ? '' : 'No revenue in this range'))
      : td(clickable(pct(c.margin), spec('Margin')), cls(c.profitColour));
    const na = (applies, why) => (applies === false ? dash('Not part of this deal') : nd(why || 'No data'));
    const ppl = c.profitPerLead == null ? td(na(c.pplApplies, 'No leads in this range'))
      : td(clickable(money(c.profitPerLead), spec('Profit per lead')), c.profitPerLead < 0 ? 'c-red' : '');
    const cpl = c.costPerLead == null ? td(na(c.cplApplies, 'No leads in this range'))
      : td(clickable(money(c.costPerLead), spec('Cost per lead')) + ' <span class="ov-slash">/</span> ' +
        (c.pricePerLead == null ? dash('No price per lead') : clickable(money(c.pricePerLead), spec('Price per lead'))),
        cls(c.cplColour), 'Cost per lead / price per lead');

    const caseLabel = c.caseLabel || 'Cost per signed case';
    const caseCell = c.caseApplies === false ? td(dash('Not part of this deal')) : td(
      '<div>' + (c.costPerCase == null ? dash(c.caseNote || 'No data') : clickable(money(c.costPerCase), spec(caseLabel))) +
      ' <span class="ov-slash">/</span> ' +
      (c.pricePerCase == null ? dash('No price per case on Settings for this client and state') : clickable(money(c.pricePerCase), spec('Price per case'))) +
      '</div><div class="ov-metric-label">' + esc(caseLabel) + '</div>',
      cls(c.caseColour), caseLabel + ' versus our price');

    const cut = data.settings.caseOrangeOfTarget;
    const caseWord = c.caseColour === 'red' ? 'Above target'
      : c.caseColour === 'orange' ? 'Above ' + (cut == null ? 'the orange line of' : pctWhole(cut) + ' of') + ' target'
      : c.caseColour === 'green' ? 'Within target' : (c.targetNote || 'No target');
    const target = c.target == null ? td(na(c.targetApplies, c.targetNote || 'No target set'))
      : td(clickable(money(c.target), spec('Target cost per case')), cls(c.caseColour), caseWord);

    const repl = c.replacement == null ? td(na(c.replApplies, c.replNote || 'No data'))
      : td(clickable(pct(c.replacement), spec('Replacement')), cls(c.replColour), c.replSource || 'Replacement rate');
    const leads = c.leads ? td(clickable(int(c.leads.sent) + ' / ' + int(c.leads.accepted), spec('Leads')), '', 'Leads sent / accepted') : td(nd('Leads are not in raw_current'));
    const pack = packCell(c);
    return name + status + profit + margin + ppl + cpl + caseCell + target + repl + leads + pack;
  }

  function packCell(c) {
    if (!c.isPack) return td(dash('Not a lead pack'));
    if (!c.pack) return td(nd('No pack row on from_mark_ppl'));
    const p = c.pack;
    let pace = '';
    if (p.delivered != null && p.packSize != null) pace = int(p.delivered) + '/' + int(p.packSize);
    else if (p.pctDelivered != null) pace = pct(p.pctDelivered);
    else if (p.pace) pace = esc(p.pace);
    else return td(nd('Pack row has no delivered count or pace'));
    const flag = String(p.flag || '').trim();
    const runningOut = /pack about to run out|run(?:ning)?\s*out|almost out|low remaining/i.test(flag);
    const paceNote = p.pace && pace !== p.pace ? '<div class="ov-flagline">' + esc(p.pace) + '</div>' : '';
    const badge = runningOut ? '<div class="ov-runout">Pack about to run out</div>' : '';
    const rest = flag.replace(/pack about to run out/ig, '').replace(/^[\s—\-:,]+/, '').trim();
    const flagLine = rest ? '<div class="ov-flagline">' + esc(rest) + '</div>' : (!runningOut && flag ? '<div class="ov-flagline">' + esc(flag) + '</div>' : '');
    return td('<div>' + pace + '</div>' + paceNote + badge + flagLine, 'ov-pack', 'Delivery pace');
  }

  function renderTable() {
    const groupsAll = M().groups;
    const names = new Map();
    for (const g of groupsAll) for (const c of g.clients) {
      if (!names.has(c.name)) names.set(c.name, new Set());
      names.get(c.name).add(g.state);
    }
    const multiState = new Set([...names].filter(([, st]) => st.size > 1).map(([n]) => n));
    let html = '';
    if (statusFilter) {
      const n = groupsAll.reduce((a, g) => a + g.clients.filter((c) => c.status === statusFilter).length, 0);
      html += '<tr class="ov-filter-row"><td colspan="11">Showing ' + n + ' ' + WORD[statusFilter] + (n === 1 ? '' : ' clients') +
        ' · <span class="ov-click" data-clear-filter="1">Show all</span></td></tr>';
    }
    for (const g of groupsAll) {
      const shown = statusFilter ? g.clients.filter((c) => c.status === statusFilter) : g.clients;
      if (!shown.length) continue;
      const s = subtotalOf(shown);
      const keys = shown.map((c) => c.key);
      const spec = (what) => rowsSpec('mtd', g.label + ' · ' + what, { clients: keys });
      const profitBit = s.hasData
        ? clickable(money(s.profit), spec('Profit'), '', moneyExact(s.profit))
        : nd('No priced rows in this state');
      html += '<tr class="ov-state-row"><td class="ov-client" colspan="2"><span class="ov-state-name">' + esc(g.label) + '</span>' +
        (s.incomplete ? ' <span class="ov-nd" title="A client in this state has no price">incomplete</span>' : '') + '</td>' +
        td(profitBit, s.hasData ? cls(profitTone({ profit: s.profit, margin: s.margin }, true)) : '', 'State total') +
        '<td colspan="8"></td></tr>';
      for (const c of shown) html += '<tr class="ov-row">' + clientCells(c, multiState) + '</tr>';
      const marginBit = s.margin == null ? dash('No revenue in this state') : clickable(pct(s.margin), spec('Margin'), '', 'Margin recomputed from the summed dollars');
      const marginTone = s.margin == null ? '' : cls(profitTone({ profit: s.profit, margin: s.margin }, s.hasData));
      const leadsBit = s.leads ? clickable(int(s.leads.sent) + ' / ' + int(s.leads.accepted), spec('Leads'), '', 'Sum of leads sent / accepted') : dash('No leads');
      html += '<tr class="ov-subtotal"><td class="ov-client" colspan="2">Subtotal</td>' +
        td(s.hasData ? clickable(money(s.profit), spec('Profit'), '', moneyExact(s.profit)) : nd('No priced rows'), s.hasData ? cls(profitTone({ profit: s.profit, margin: s.margin }, true)) : '') +
        td(marginBit, marginTone) + '<td></td><td></td><td></td><td></td><td></td>' +
        td(leadsBit) + '<td></td></tr>';
    }
    $('#client-body').innerHTML = html || '<tr><td colspan="11" class="empty-msg">No active clients in this range.</td></tr>';
    const p = M();
    $('#table-sub').textContent = 'Month to date · ' + rangeText(p) + ' · subtotals add dollars and leads, then recompute margin';
  }

  function renderLegend() {
    const s = data.settings;
    const marginCut = s.orangeBand == null ? 'the Settings orange band' : pctWhole(s.orangeBand);
    const replOrange = s.orangeReplacement == null ? 'the Settings orange line' : pctWhole(s.orangeReplacement);
    const replRed = s.maxReplacement == null ? 'the Settings max' : pctWhole(s.maxReplacement);
    const caseCut = s.caseOrangeOfTarget == null ? 'the Settings line' : pctWhole(s.caseOrangeOfTarget);
    $('#legend').innerHTML =
      '<span class="c-red">Red</span> — losing money, replacement above ' + replRed + ', or cost per case above target. ' +
      '<span class="c-orange">Orange</span> — margin under ' + marginCut + ', replacement from ' + replOrange + ', or cost per case above ' + caseCut + ' of target. ' +
      '<span class="c-green">Green</span> — inside those cutoffs. ' +
      '<span class="c-grey">Grey</span> — missing data or a missing target. Never shown as $0 or green. ' +
      'Walker rows say Cost per QMVA. Pack rows say Cost per signed case. ' +
      'A buyer in several states has a row in each. Nationwide is its own group. Click a number for the rows behind it.';
  }

  function renderNotices() {
    let html = '';
    if (data.error) html += '<div class="ov-notice is-error">Can’t reach the Client Profitability sheet right now — showing the last good read' + (data.lastGoodAt ? ' from ' + ptTime(data.lastGoodAt) : '') + '.</div>';
    if (data.checks && data.checks.length) {
      html += '<details class="ov-notice is-error"><summary>Summary and raw_current disagree on ' + data.checks.length + ' number' + (data.checks.length > 1 ? 's' : '') + '</summary><ul>' +
        data.checks.map((c) => '<li>' + esc(c.client) + ' — ' + esc(c.metric) + ': Summary ' + moneyExact(c.summary) + ', raw_current ' + moneyExact(c.raw) + ' (' + moneyExact(c.diff) + ')</li>').join('') + '</ul></details>';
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
    $('#drawer').classList.add('is-open'); $('#scrim').classList.add('is-open');
    $('#drawer').setAttribute('aria-hidden', 'false');
  }
  function closeDrawer() {
    $('#drawer').classList.remove('is-open'); $('#scrim').classList.remove('is-open');
    $('#drawer').setAttribute('aria-hidden', 'true');
  }
  function rowsDetail(spec) {
    const rows = data.detail.filter((r) => r.date >= spec.start && r.date <= spec.end &&
      (!spec.group || r.group === spec.group) && (!spec.clients || spec.clients.includes(r.client)) && (!spec.states || spec.states.includes(r.state)));
    if (!rows.length) return '<p class="empty-msg">No raw_current rows for this selection.</p>';
    const byClient = new Map();
    for (const r of rows) { if (!byClient.has(r.name)) byClient.set(r.name, []); byClient.get(r.name).push(r); }
    const tot = (rs) => rs.reduce((a, r) => ({ sent: a.sent + r.sent, acc: a.acc + r.accepted, ret: r.returned == null ? a.ret : (a.ret || 0) + r.returned, cost: a.cost + r.cost, rev: a.rev + r.revenue, profit: a.profit + r.profit }), { sent: 0, acc: 0, ret: null, cost: 0, rev: 0, profit: 0 });
    const line = (c, label, t, extra) => '<tr class="' + c + '"><td>' + label + '</td><td class="num">' + int(t.sent) + ' / ' + int(t.acc) + '</td><td class="num">' + (t.ret == null ? nd('Returns not reported') : int(t.ret)) + '</td><td class="num">' + moneyExact(t.cost) + '</td><td class="num">' + moneyExact(t.rev) + '</td><td class="num ' + (t.profit < 0 ? 'c-red' : '') + '">' + moneyExact(t.profit) + '</td><td>' + (extra || '') + '</td></tr>';
    let html = '<table><thead><tr><th>Client / day / source</th><th class="num">Sent / accepted</th><th class="num">Returned</th><th class="num">Cost</th><th class="num">Revenue</th><th class="num">Profit</th><th>Loaded (PT)</th></tr></thead><tbody>';
    html += line('ov-subtotal', 'Total', tot(rows), '');
    for (const [name, rs] of [...byClient.entries()].sort()) {
      html += line('ov-d-client', esc(name), tot(rs), '<span class="ov-muted">' + esc(rs[0].rule) + '</span>');
      const byDay = new Map();
      for (const r of rs) { if (!byDay.has(r.date)) byDay.set(r.date, []); byDay.get(r.date).push(r); }
      for (const [day, ds] of [...byDay.entries()].sort().reverse()) {
        html += line('ov-d-day', shortDate(day) + ' (' + new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ')', tot(ds), '');
        for (const r of ds) html += line('ov-d-src', esc(r.source) + (r.platform ? ' · ' + esc(r.platform) : '') + (r.revenueMissing ? ' <span class="ov-nd">no price</span>' : ''), { sent: r.sent, acc: r.accepted, ret: r.returned, cost: r.cost, rev: r.revenue, profit: r.profit }, '<span class="ov-muted">' + esc(r.loadedAt ? ptTime(r.loadedAt) : '') + '</span>');
      }
    }
    return html + '</tbody></table>';
  }
  function showDetail(spec) {
    if (!spec) return;
    if (spec.kind === 'rows') return openDrawer(spec.title, 'raw_current · client, then day, then source · Pacific time', rowsDetail(spec));
    if (spec.kind === 'filter') {
      statusFilter = spec.colour;
      render();
      const table = document.querySelector('.ov-table');
      if (table) table.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (spec.kind === 'status') {
      const list = M().groups.flatMap((g) => g.clients.map((c) => ({ ...c, groupLabel: g.label })));
      return openDrawer('Client status', 'Month to date · click a client for its rows', list.length
        ? '<table><tbody>' + list.map((c) => '<tr><td><span class="ov-dot ' + c.status + '"></span> ' + clickable(esc(fullName(c)), rowsSpec('mtd', fullName(c), { clients: [c.key] })) + '</td><td>' + esc(c.groupLabel) + '</td><td class="ov-muted">' + esc(c.statusNote || WORD[c.status]) + '</td></tr>').join('') + '</tbody></table>'
        : '<p class="empty-msg">None.</p>');
    }
    if (spec.kind === 'fresh') {
      const f = data.freshness;
      return openDrawer('Data freshness', 'Red if any source is over 24 hours old. Orange after 10:15 AM PT when yesterday has no loaded_at after that run (' + ptTime(f.lastRun) + ').',
        '<table><thead><tr><th>Source</th><th>Last loaded</th><th class="num">Age</th></tr></thead><tbody>' +
        (f.summaryThrough ? '<tr><td>Summary tab</td><td>Data through ' + longDate(f.summaryThrough) + '</td><td class="num"></td></tr>' : '') +
        (f.sources || []).map((s) => '<tr><td>' + esc(s.source) + '</td><td>' + ptTime(s.loadedAt) + '</td><td class="num ' + (s.ageHours > 24 ? 'c-red' : '') + '">' + (s.ageHours >= 48 ? (s.ageHours / 24).toFixed(1) + ' days' : Math.round(s.ageHours) + 'h') + '</td></tr>').join('') + '</tbody></table>');
    }
  }

  function render() {
    details.length = 0;
    const p = M();
    const through = p.end === data.yesterday ? '' : ' Sheet is through ' + longDate(p.end) + ', so “yesterday” is that day until the next load.';
    $('#range').textContent = 'Month to date · ' + rangeText(p) + ' · Pacific time.' + through;
    renderNotices();
    renderCards();
    renderTable();
    renderLegend();
  }

  function load(force) {
    $('#live-text').textContent = force ? 'Re-reading the sheet…' : 'Loading…';
    const btn = $('#refresh-btn');
    if (btn) btn.classList.toggle('is-spinning', !!force);
    fetch('/overview-api/' + (force ? 'refresh' : 'data'), { method: force ? 'POST' : 'GET', cache: 'no-store' })
      .then((r) => { if (r.status === 403) { location.href = '/'; throw new Error('forbidden'); } return r.json(); })
      .then((d) => {
        if (btn) btn.classList.remove('is-spinning');
        if (d.loading) { $('#live-text').textContent = 'Reading the sheet…'; setTimeout(load, 4000); return; }
        if (!d.periods) { $('#live-text').textContent = 'Sheet read failed'; $('#notices').innerHTML = '<div class="ov-notice is-error">' + esc(d.error || 'No data') + '</div>'; return; }
        data = d;
        render();
        $('#live-text').textContent = 'Checked ' + new Date().toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }) + ' PT';
      })
      .catch(() => { if (btn) btn.classList.remove('is-spinning'); });
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-filter]')) { statusFilter = null; render(); return; }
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
