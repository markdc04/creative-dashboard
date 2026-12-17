// Fills the Pack & billing panel. Whop is rendered only when the server included it.
(function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function num(n) {
    return n == null || !isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US');
  }
  function money(amount, currency) {
    if (amount == null || !isFinite(amount)) return '—';
    const body = Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (amount < 0 ? '-$' : '$') + body + (currency && currency !== 'USD' ? ' ' + currency : '');
  }
  function whopText(w) {
    if (!w) return '';
    if (!w.connected) return 'Whop not connected';
    if (w.label === 'Whop unavailable') return 'Whop unavailable';
    if (!w.matched) return w.label || 'No Whop match';
    const when = w.lastPaymentDate ? ' · last payment ' + w.lastPaymentDate : '';
    const amt = w.lastPaymentAmount != null ? ' · ' + money(w.lastPaymentAmount, w.currency) : '';
    const synced = w.syncedAt ? ' · Last synced ' + w.syncedAt : '';
    return (w.status || w.label || '—') + when + amt + synced;
  }
  function signedCaseHtml(line) {
    const view = window.LoudrPacks ? LoudrPacks.signedCaseDisplay(line) : null;
    const goal = line.signedGoal != null && isFinite(Number(line.signedGoal)) && Number(line.signedGoal) > 0 ? Number(line.signedGoal) : null;
    const signed = line.signed != null && isFinite(Number(line.signed)) ? Number(line.signed) : null;
    const leads = line.leadCount != null && isFinite(Number(line.leadCount)) ? Number(line.leadCount) : null;
    const leadsLabel = view ? view.leadsLabel : (leads != null ? leads + ' leads · no cap' : 'No lead cap');
    const remainingLabel = view ? view.remainingLabel : '';
    const pct = view ? view.barPercent : (window.LoudrPacks ? LoudrPacks.barPercent(signed, goal) : null);
    const signedValue = goal != null && signed != null ? signed + ' / ' + goal : '—';
    const stillValue = line.remaining != null && isFinite(Number(line.remaining)) ? num(line.remaining) : '—';
    const bar = pct == null ? '' : '<div class="pack-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + (goal == null ? 0 : goal) + '" aria-valuenow="' + (signed == null ? 0 : signed) + '"><div class="pack-bar-fill" style="width:' + pct + '%"></div></div>';
    const order = line.orderAmount != null && isFinite(Number(line.orderAmount))
      ? '<p class="pack-note">$' + esc(Math.round(Number(line.orderAmount)).toLocaleString('en-US')) + ' order · no price per lead</p>'
      : '<p class="pack-note">No lead cap · no price per lead</p>';
    const history = line.history ? '<p class="pack-note">' + esc(line.history) + '</p>' : '';
    const note = line.renewalNote ? '<p class="pack-note">' + esc(line.renewalNote) + '</p>' : '';
    return '<div class="pack-line">' +
      (line.label ? '<div class="pack-name">' + esc(line.label) + '</div>' : '') +
      '<div class="pack-grid">' +
      '<div><div class="pack-label">Leads</div><div class="pack-value">' + (leads == null ? '—' : num(leads)) + '</div><div class="pack-note">No cap</div></div>' +
      '<div><div class="pack-label">Signed cases</div><div class="pack-value">' + esc(signedValue) + '</div></div>' +
      '<div><div class="pack-label">Still needed</div><div class="pack-value">' + stillValue + '</div></div>' +
      '</div>' + bar +
      '<p class="pack-note">' + esc(leadsLabel) + (remainingLabel ? ' · ' + esc(remainingLabel) : '') + '</p>' +
      order + history + note + '</div>';
  }
  function render(billing, opts) {
    const panel = document.getElementById('pack-panel');
    const body = document.getElementById('pack-body');
    if (!panel || !body) return;
    const side = opts && opts.side;
    let lines = (billing && billing.lines) || [];
    // A lead pack needs a size and a delivered count. A blank delivered cell is not zero.
    // A signed-case line has no pack size; it still renders, and its bar is omitted
    // when there is no goal to divide by.
    lines = lines.filter((l) => {
      if (!l) return false;
      if (l.mode === 'signed-cases') return l.signedGoal != null || l.leadCount != null || (l.orderAmount != null && isFinite(l.orderAmount));
      return l.purchased != null && l.delivered != null && isFinite(l.purchased) && isFinite(l.delivered);
    });
    if (side) lines = lines.filter((l) => l.key === side);
    if (!lines.length) { panel.hidden = true; body.innerHTML = ''; return; }
    panel.hidden = false;
    const whop = billing && billing.whop;
    body.innerHTML = lines.map((line) => {
      if (line.mode === 'signed-cases') return signedCaseHtml(line);
      const flagText = line.renewalNote ? '' : (line.complete ? 'Renewal due' : (line.renewal ? 'Renewal approaching' : ''));
      const flag = flagText ? '<p class="pack-flag">' + esc(flagText) + (line.renewalWhy ? ' — ' + esc(line.renewalWhy) : '') + '</p>' : '';
      const note = line.renewalNote ? '<p class="pack-note">' + esc(line.renewalNote) + '</p>' : '';
      const price = line.pricePerLead != null && isFinite(Number(line.pricePerLead)) ? '<p class="pack-note">$' + esc(line.pricePerLead) + ' per lead</p>' : '';
      const history = line.history ? '<p class="pack-note">' + esc(line.history) + '</p>' : '';
      const reps = (line.replacements || []).length ? '<table class="pack-table"><thead><tr><th>Invoice</th><th>To replace</th><th>Sent after</th><th>Still owed</th></tr></thead><tbody>' +
        line.replacements.map((r) => '<tr' + (r.open ? ' class="is-open"' : '') + '><td>' + r.n + (r.open ? ' (open)' : '') + '</td><td>' + r.owed + '</td><td>' + r.delivered + '</td><td>' + r.still + '</td></tr>').join('') +
        '</tbody></table><p class="pack-note">To replace is out of state plus invalid phone on that invoice, the same count as the To Replace tile. Sent after is later leads counted toward that invoice, up to the number owed.</p>' : '';
      const pay = (line.whop || whop) ? '<p class="pack-whop">Whop · ' + esc(whopText(line.whop || whop)) + '</p>' : '';
      const leftLabel = line.over > 0 ? 'Over' : 'Remaining';
      const leftValue = line.over > 0 ? num(line.over) : num(line.remaining);
      return '<div class="pack-line">' +
        (line.label ? '<div class="pack-name">' + esc(line.label) + '</div>' : '') +
        '<div class="pack-grid">' +
        '<div><div class="pack-label">Purchased</div><div class="pack-value">' + num(line.purchased) + '</div></div>' +
        '<div><div class="pack-label">Delivered</div><div class="pack-value">' + num(line.delivered) + '</div></div>' +
        '<div><div class="pack-label">' + leftLabel + '</div><div class="pack-value">' + leftValue + '</div></div>' +
        '</div>' + price + history + note + flag + reps + pay + '</div>';
    }).join('');
  }
  window.LoudrPack = { render };
})();
