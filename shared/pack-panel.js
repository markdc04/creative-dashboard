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
    if (!w.matched) return 'No Whop match';
    const when = w.lastPaymentDate ? ' · last payment ' + w.lastPaymentDate : '';
    const amt = w.lastPaymentAmount != null ? ' · ' + money(w.lastPaymentAmount, w.currency) : '';
    return (w.status || w.label || '—') + when + amt;
  }
  function render(billing, opts) {
    const panel = document.getElementById('pack-panel');
    const body = document.getElementById('pack-body');
    if (!panel || !body) return;
    const side = opts && opts.side;
    let lines = (billing && billing.lines) || [];
    // Delivered has to be a real count. A blank delivered cell is not zero.
    lines = lines.filter((l) => l && l.purchased != null && l.delivered != null);
    if (side) lines = lines.filter((l) => l.key === side);
    if (!lines.length) { panel.hidden = true; body.innerHTML = ''; return; }
    panel.hidden = false;
    const whop = billing && billing.whop;
    body.innerHTML = lines.map((line) => {
      const flagText = line.complete ? 'Renewal due' : (line.renewal ? 'Renewal approaching' : '');
      const flag = flagText ? '<p class="pack-flag">' + esc(flagText) + (line.renewalWhy ? ' — ' + esc(line.renewalWhy) : '') + '</p>' : '';
      const pay = (line.whop || whop) ? '<p class="pack-whop">Whop · ' + esc(whopText(line.whop || whop)) + '</p>' : '';
      const leftLabel = line.over > 0 ? 'Over' : 'Remaining';
      const leftValue = line.over > 0 ? num(line.over) : num(line.remaining);
      return '<div class="pack-line">' +
        (line.label ? '<div class="pack-name">' + esc(line.label) + '</div>' : '') +
        '<div class="pack-grid">' +
        '<div><div class="pack-label">Purchased</div><div class="pack-value">' + num(line.purchased) + '</div></div>' +
        '<div><div class="pack-label">Delivered</div><div class="pack-value">' + num(line.delivered) + '</div></div>' +
        '<div><div class="pack-label">' + leftLabel + '</div><div class="pack-value">' + leftValue + '</div></div>' +
        '</div>' + flag + pay + '</div>';
    }).join('');
  }
  window.LoudrPack = { render };
})();
