(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US');
  const pct = (n) => (n * 100).toFixed(1) + '%';
  const int = (n) => Math.round(n).toLocaleString('en-US');
  const quiet = (why) => '<span class="ov-quiet" title="' + esc(why || 'No data') + '">No data</span>';
  const dash = (why) => '<span class="ov-muted" title="' + esc(why || '') + '">—</span>';

  const WORD = { green: 'On track', orange: 'At risk', red: 'Off track', grey: 'No data' };
  let data = null;
  let statusFilter = null;
  let showAll = false;
  let breakdownOpen = false;
  const collapsed = new Set();
  const details = [];

  function clickable(text, spec, title) {
    details.push(spec);
    return '<span class="ov-click" data-d="' + (details.length - 1) + '" title="' + esc(title || 'Show the rows') + '">' + text + '</span>';
  }
  const td = (inner, title) => '<td class="num"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + inner + '</td>';
  const shown = (n) => (n == null || !isFinite(Number(n)) ? '—' : int(n));
  const convText = (m) => (!m || m.conversion == null ? '—' : pct(m.conversion));
  const caseText = (m) => (!m || m.costPerCase == null ? '—' : money(m.costPerCase));
  const colCount = () => (showAll ? 18 : 15);

  function moneyCell(row, spec) {
    if (row.unnetted && row.profit == null && row.revenue != null) {
      return td(clickable(money(row.revenue) + '<div class="ov-kind">collected</div>', spec, row.profitNote || 'Payments received. Not a profit.'));
    }
    if (row.unnetted && row.profit == null) return td(dash(row.profitNote || 'Not combined'));
    if (row.profit == null) return td(quiet(row.error || 'No profit for this client'));
    const label = row.unnetted ? money(row.profit) + '<div class="ov-kind">fee</div>' : money(row.profit);
    return td(clickable(label, spec, row.profitNote || money(row.profit)));
  }
  function marginCell(row, spec) {
    if (row.unnetted) return td(dash(row.marginNote || 'Not combined'));
    if (row.margin == null) return td(quiet(row.error || 'No margin for this client'));
    return td(clickable(pct(row.margin), spec));
  }
  function clientSpendCell(row) {
    if (row.clientAdSpend == null) return td(dash(row.kind === 'PPL' ? 'Included in profit' : 'No client ad spend'));
    return td(money(row.clientAdSpend), 'Paid by the client. Not subtracted from the fee or from payments.');
  }

  function renderFresh() {
    const dot = $('#fresh-dot');
    const problems = data.problems || [];
    if (problems.length) {
      dot.className = 'ov-dot orange';
      $('#fresh-text').textContent = problems.length + ' source' + (problems.length > 1 ? 's' : '') + ' unavailable';
      $('#fresh-pill').title = problems.map((p) => p.name + ': ' + p.error).join('\n');
      return;
    }
    const mins = data.updatedMinutes;
    dot.className = 'ov-dot green';
    $('#fresh-text').textContent = mins == null ? 'Waiting for the first read' : mins < 1 ? 'Updated just now' : 'Updated ' + mins + ' min ago';
    $('#fresh-pill').title = 'Each client dashboard refreshes on its own. This page reads those same numbers.';
  }

  function renderKpis() {
    const t = data.totals || {};
    const y = data.yesterday || {};
    const waiting = (t.waiting || []).join(', ');
    const profit = t.hasData ? '<div class="ov-kpi-value">' + clickable(money(t.profit), { kind: 'rows', who: 'all', what: 'profit' }, 'All clients') + '</div>' : '<div class="ov-kpi-value">' + quiet(waiting ? 'Waiting on ' + waiting : 'No client totals yet') + '</div>';
    const margin = t.hasData && t.margin != null ? '<div class="ov-kpi-value">' + clickable(pct(t.margin), { kind: 'rows', who: 'all', what: 'profit' }) + '</div>' : '<div class="ov-kpi-value">' + quiet(waiting ? 'Waiting on ' + waiting : 'No revenue yet') + '</div>';
    const yday = y.hasData ? '<div class="ov-kpi-value">' + clickable(money(y.profit), { kind: 'rows', who: 'all', what: 'yesterday' }) + '</div>' : '<div class="ov-kpi-value">' + quiet((y.waiting || []).length ? 'Waiting on ' + y.waiting.join(', ') : 'No rows yesterday') + '</div>';
    const sc = data.counts || {};
    const dots = ['green', 'orange', 'red', 'grey'].map((c) => clickable('<span class="ov-dot ' + c + '"></span>' + (sc[c] || 0), { kind: 'filter', colour: c }, WORD[c])).join('');
    $('#kpis').innerHTML =
      '<div class="ov-kpi"><div class="ov-kpi-label">Profit</div>' + profit +
      '<button type="button" class="ov-textbtn" data-breakdown="1">' + (breakdownOpen ? 'Hide breakdown' : 'Breakdown') + '</button></div>' +
      '<div class="ov-kpi"><div class="ov-kpi-label">Margin</div>' + margin + '</div>' +
      '<div class="ov-kpi"><div class="ov-kpi-label">Yesterday</div>' + yday + '</div>' +
      '<div class="ov-kpi"><div class="ov-kpi-label">Clients</div><div class="ov-health">' + dots + '</div></div>';
  }

  function renderBreakdown() {
    const el = $('#breakdown');
    el.hidden = !breakdownOpen;
    if (!breakdownOpen) { el.innerHTML = ''; return; }
    const rows = (data.clients || []).map((c) => '<tr><td>' + esc(c.name) + '</td><td>' + (c.profit == null ? (c.unnetted ? dash(c.profitNote) : quiet(c.error)) : clickable(money(c.profit), { kind: 'rows', who: c.key, what: 'profit' })) + '</td><td class="ov-muted">' + esc(c.source || '') + '</td></tr>').join('');
    el.innerHTML = '<table class="ov-mini"><thead><tr><th>Client</th><th>Profit</th><th>Where it comes from</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  function sumOf(rows) {
    const known = (key) => rows.every((r) => r[key] != null);
    const revenue = known('revenue') ? rows.reduce((a, r) => a + r.revenue, 0) : null;
    const profit = known('profit') ? rows.reduce((a, r) => a + r.profit, 0) : null;
    return {
      leads: known('leads') ? rows.reduce((a, r) => a + r.leads, 0) : null,
      signed: known('signed') ? rows.reduce((a, r) => a + r.signed, 0) : null,
      profit, margin: revenue > 0 && profit != null ? profit / revenue : null,
    };
  }

  function renderTable() {
    const extraHead = showAll ? '<th class="num">Cost / lead</th><th class="num">Cost / case</th><th class="num">Revenue</th>' : '';
    const billingHead = '<th class="num">Pack</th><th class="num">Renewal</th><th class="num">Whop</th><th class="num">Account</th><th class="num">Week conv.</th><th class="num">Week cost / case</th><th class="num">Overall conv.</th><th class="num">Overall cost / case</th>';
    $('#client-head').innerHTML = '<tr><th class="ov-client">Client</th><th class="ov-dotcol" aria-label="Status"></th><th class="num">Leads</th><th class="num">Signed</th><th class="num">Profit</th><th class="num">Margin</th><th class="num">Client ad spend</th>' + billingHead + extraHead + '</tr>';
    document.querySelector('.ov-table').classList.toggle('is-full', showAll);
    $('#cols-btn').textContent = showAll ? 'Hide extra columns' : 'Show all columns';
    const groups = new Map();
    for (const c of data.clients || []) {
      if (statusFilter && c.status !== statusFilter) continue;
      if (!groups.has(c.stateLabel || 'Other')) groups.set(c.stateLabel || 'Other', []);
      groups.get(c.stateLabel || 'Other').push(c);
    }
    let html = '';
    const span = colCount();
    if (statusFilter) {
      const n = [...groups.values()].reduce((a, list) => a + list.length, 0);
      html += '<tr class="ov-filter"><td colspan="' + span + '">' + n + ' ' + WORD[statusFilter].toLowerCase() + ' · <span class="ov-click" data-clear-filter="1">Clear</span></td></tr>';
    }
    for (const [label, rows] of groups) {
      const s = sumOf(rows);
      const open = !collapsed.has(label);
      if (rows.length > 1) {
        const spendKnown = rows.every((r) => r.clientAdSpend != null);
        const blanks = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
        const extra = blanks + (showAll ? '<td></td><td></td>' + td(rows.every((r) => r.revenue != null) ? money(rows.reduce((a, r) => a + r.revenue, 0)) : quiet('')) : '');
        html += '<tr class="ov-state"><td class="ov-client"><button type="button" class="ov-state-btn" data-toggle-state="' + esc(label) + '"><span class="ov-chev' + (open ? ' is-open' : '') + '"></span>' + esc(label) + '</button></td><td></td>' +
          td(s.leads == null ? quiet('A client in this state has no lead count') : int(s.leads)) +
          td(s.signed == null ? quiet('A client in this state has no signed count') : int(s.signed)) +
          td(s.profit == null ? quiet('Profit is waiting on a source') : money(s.profit)) +
          td(s.margin == null ? dash('') : pct(s.margin)) +
          td(spendKnown ? money(rows.reduce((a, r) => a + r.clientAdSpend, 0)) : dash('')) + extra + '</tr>';
        if (!open) continue;
      }
      for (const c of rows) {
        const name = '<td class="ov-client"><div class="ov-name" title="' + esc(c.source || '') + '">' + (c.href ? '<a href="' + esc(c.href) + '">' + esc(c.name) + '</a>' : esc(c.name)) + (c.kind ? '<div class="ov-kind">' + esc(c.kind) + '</div>' : '') + '</div></td>';
        const dot = '<td class="ov-dotcol"><span class="ov-dot ' + c.status + '" title="' + esc(c.statusNote || WORD[c.status]) + '" aria-label="' + esc(WORD[c.status]) + '"></span></td>';
        const leads = c.leads == null ? td(quiet(c.error)) : td(clickable(int(c.leads), { kind: 'rows', who: c.key, what: 'leads' }));
        const signed = c.signed == null ? td(quiet(c.error)) : td(clickable(int(c.signed), { kind: 'rows', who: c.key, what: 'signed' }));
        const more = showAll
          ? td(c.costPerLead == null ? dash('') : money(c.costPerLead)) + td(c.costPerCase == null ? dash('') : money(c.costPerCase)) + td(c.revenue == null ? dash('') : money(c.revenue))
          : '';
        const packs = c.packs || [];
        const signedPack = (p) => {
          const goal = Number(p.signedGoal);
          const signed = Number(p.signed);
          const hasGoal = isFinite(goal) && goal > 0 && isFinite(signed);
          const pct = hasGoal ? Math.max(0, Math.min(100, Math.round((signed / goal) * 100))) : null;
          const bar = pct == null ? '' : '<span class="ov-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + goal + '" aria-valuenow="' + signed + '"><span style="width:' + pct + '%"></span></span>';
          const leads = p.leadCount != null && isFinite(Number(p.leadCount)) ? int(p.leadCount) + ' leads · no cap' : 'No lead cap';
          const left = p.remaining != null && isFinite(Number(p.remaining)) ? (Number(p.remaining) === 0 ? 'Goal reached' : int(p.remaining) + ' still needed') : '';
          return (hasGoal ? 'Signed cases: ' + int(signed) + ' / ' + int(goal) : 'Signed cases') + bar
            + '<span class="ov-mini-metric">' + esc([leads, left].filter(Boolean).join(' · ')) + '</span>'
            + (p.history ? '<span class="ov-mini-metric">' + esc(p.history) + '</span>' : '');
        };
        const packInner = !packs.length
          ? dash(c.kind === 'PPL' ? 'No pack on the tracker' : 'Agency, not a lead pack')
          : packs.map((p) => p.mode === 'signed-cases'
            ? signedPack(p)
            : (p.label ? esc(p.label) + ': ' : '') + shown(p.purchased) + ' / ' + shown(p.delivered) + ' / ' + (p.over > 0 ? p.over + ' over' : shown(p.remaining)) + (p.history ? '<span class="ov-mini-metric">' + esc(p.history) + '</span>' : '')).join('<br>');
        const signedOnly = packs.length > 0 && packs.every((p) => p.mode === 'signed-cases');
        const noted = packs.map((p) => p.renewalNote).filter(Boolean);
        const renew = signedOnly
          ? (packs.some((p) => p.goalReached) ? '<span class="ov-mini-metric">Goal reached</span>' : dash('No lead cap'))
          : noted.length
          ? '<span class="ov-mini-metric">' + esc(noted.join(' ')) + '</span>'
          : packs.some((p) => p.complete)
          ? '<span class="ov-renew" title="' + esc(packs.filter((p) => p.complete).map((p) => p.renewalWhy).join('; ')) + '">Due</span>'
          : packs.some((p) => p.renewal)
          ? '<span class="ov-renew" title="' + esc(packs.filter((p) => p.renewal).map((p) => p.renewalWhy).join('; ')) + '">Approaching</span>'
          : dash('');
        const whop = !c.whop ? dash('')
          : (c.whop.matched && (c.whop.status || c.whop.lastPaymentDate)
            ? esc(c.whop.status || c.whop.label) + (c.whop.lastPaymentDate ? '<span class="ov-mini-metric">' + esc(c.whop.lastPaymentDate) + (c.whop.lastPaymentAmount != null ? ' · $' + Math.round(c.whop.lastPaymentAmount).toLocaleString('en-US') : '') + '</span>' : '')
            : esc(c.whop.label || 'Whop not connected'));
        const account = c.account
          ? esc(c.account.state === 'paused' ? 'Paused' : c.account.state === 'launched' ? 'Launched' : c.account.state) + (c.account.why ? '<span class="ov-mini-metric">' + esc(c.account.why) + '</span>' : '')
          : dash('No launched or paused status on the sheet');
        const packTitle = packs.some((p) => p.mode === 'signed-cases') ? 'Signed cases / goal. Leads are not capped.' : 'Purchased / delivered / remaining';
        const billing = td(packInner, packTitle) + td(renew) + td(whop) + td(account) + td(convText(c.week)) + td(caseText(c.week)) + td(convText(c.overall)) + td(caseText(c.overall));
        html += '<tr class="ov-row">' + name + dot + leads + signed + moneyCell(c, { kind: 'rows', who: c.key, what: 'profit' }) + marginCell(c, { kind: 'rows', who: c.key, what: 'profit' }) + clientSpendCell(c) + billing + more + '</tr>';
      }
    }
    $('#client-body').innerHTML = html || '<tr><td class="ov-quiet" colspan="' + span + '">No clients loaded yet.</td></tr>';
  }

  function renderProblems() {
    const list = data.problems || [];
    $('#notices').innerHTML = list.length
      ? '<div class="ov-notice">' + list.map((p) => '<div>' + esc(p.name) + ' — ' + esc(p.error) + '</div>').join('') + '</div>'
      : '';
  }

  function rowsBody(spec) {
    const rows = spec.who === 'all' ? (data.clients || []) : (data.clients || []).filter((c) => c.key === spec.who);
    if (spec.what === 'yesterday') return '<p class="ov-quiet">Yesterday is the sum of each dashboard for that Pacific day. Open a client for the day’s rows.</p>';
    const lines = [];
    for (const c of rows) {
      const items = (c.detail || []).filter((d) => spec.what !== 'signed' || d.kind === 'signed');
      lines.push('<tr class="ov-d-client"><td colspan="2">' + esc(c.name) + '</td></tr>');
      if (!items.length) lines.push('<tr><td colspan="2" class="ov-quiet">' + esc(c.error || c.source || 'No rows') + '</td></tr>');
      for (const d of items) lines.push('<tr class="ov-d-src"><td>' + esc(d.date || '') + '</td><td>' + esc(d.label || '') + (d.kind === 'signed' ? ' · signed' : '') + '</td></tr>');
    }
    return '<table><thead><tr><th>Date</th><th>Row</th></tr></thead><tbody>' + lines.join('') + '</tbody></table>';
  }
  function openDrawer(title, sub, body) {
    $('#drawer-title').textContent = title;
    $('#drawer-sub').textContent = sub || '';
    $('#drawer-body').innerHTML = body;
    $('#drawer').classList.add('is-open');
    $('#scrim').classList.add('is-open');
  }
  function closeDrawer() {
    $('#drawer').classList.remove('is-open');
    $('#scrim').classList.remove('is-open');
  }
  function showDetail(spec) {
    if (!spec) return;
    if (spec.kind === 'filter') { statusFilter = spec.colour; collapsed.clear(); render(); document.querySelector('.ov-table').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (spec.kind === 'rows') {
      const who = spec.who === 'all' ? 'All clients' : ((data.clients || []).find((c) => c.key === spec.who) || {}).name || 'Client';
      return openDrawer(who, 'Same rows the client dashboard counts. ' + (spec.what === 'signed' ? 'Signed only.' : ''), rowsBody(spec));
    }
  }

  function render() {
    details.length = 0;
    const week = data.week;
    $('#range').textContent = 'All time, the same range each client dashboard opens on. Pacific time.'
      + (week ? ' Week is ' + week.start + ' through ' + week.end + '.' : '');
    renderProblems();
    renderFresh();
    renderKpis();
    renderBreakdown();
    renderTable();
    $('#legend').textContent = 'PPL profit is revenue minus ad spend. Agency profit is the marketing fee, and client ad spend sits in its own column. B2B is not combined. Pack figures come from each client dashboard. A signed-case row (Ruy, J Fine) shows signed cases toward the goal and does not raise a pack-cap warning. Renewal approaching means 14 or fewer leads left, or about 7 days left at the pace that tracker states. Whop shows the last payment from the whop_payments tab, or from Whop when WHOP_API_KEY is set. Week is Monday through yesterday. Conversion is signed divided by leads. A dash means that source has no figure. Green is on track. Orange is a margin under ' + Math.round((data.settings.orangeBand || 0.15) * 100) + '%. Red is losing money. Grey means that client’s source has not loaded.';
  }

  function load(force) {
    const btn = $('#refresh-btn');
    if (btn) btn.classList.toggle('is-spinning', !!force);
    fetch('/overview-api/' + (force ? 'refresh' : 'data'), { method: force ? 'POST' : 'GET', cache: 'no-store' })
      .then((r) => { if (r.status === 403) { location.href = '/'; throw new Error('forbidden'); } return r.json(); })
      .then((d) => {
        if (btn) btn.classList.remove('is-spinning');
        if (d.loading) { $('#fresh-text').textContent = 'Reading'; setTimeout(load, 4000); return; }
        if (!d.clients) { $('#fresh-text').textContent = 'Unavailable'; $('#notices').innerHTML = '<div class="ov-notice">' + esc(d.error || 'No data') + '</div>'; return; }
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
