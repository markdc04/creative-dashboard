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
  function render(billing) {
    const panel = document.getElementById('pack-panel');
    const body = document.getElementById('pack-body');
    if (!panel || !body) return;
    if (!billing) { panel.hidden = true; return; }
    panel.hidden = false;
    const lines = billing.lines || [];
    let html = '';
    if (!billing.loaded) {
      html += '<p class="pack-empty">Pack tracker has not loaded.</p>';
    } else if (!lines.length) {
      html += '<p class="pack-empty">No pack on the tracker.</p>';
    } else {
      html += lines.map((line) => {
        const flag = line.renewal ? '<p class="pack-flag">Renewal approaching' + (line.renewalWhy ? ' — ' + esc(line.renewalWhy) : '') + '</p>' : '';
        const whop = line.whop ? '<p class="pack-whop">Whop · ' + esc(whopText(line.whop)) + '</p>' : '';
        return '<div class="pack-line">' +
          (lines.length > 1 ? '<div class="pack-name">' + esc(line.label) + '</div>' : '') +
          '<div class="pack-grid">' +
          '<div><div class="pack-label">Purchased</div><div class="pack-value">' + num(line.purchased) + '</div></div>' +
          '<div><div class="pack-label">Delivered</div><div class="pack-value">' + num(line.delivered) + '</div></div>' +
          '<div><div class="pack-label">Remaining</div><div class="pack-value">' + num(line.remaining) + '</div></div>' +
          '</div>' + flag + whop + '</div>';
      }).join('');
    }
    if (billing.whop && !lines.some((l) => l.whop)) {
      html += '<p class="pack-whop">Whop · ' + esc(whopText(billing.whop)) + '</p>';
    }
    body.innerHTML = html;
  }
  window.LoudrPack = { render };
})();
