// Admin-only Client Details. The server omits `details` for every other login.
(function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function row(label, value) {
    if (value == null || value === '') return '';
    return '<div class="details-row"><div class="details-label">' + esc(label) + '</div><div>' + value + '</div></div>';
  }
  function render(details) {
    const el = document.getElementById('client-details');
    const body = document.getElementById('client-details-body');
    if (!el || !body) return;
    if (!details) { el.hidden = true; return; }
    el.hidden = false;
    if (!details.connected) {
      body.innerHTML = '<p class="pack-note">ClickUp is not connected. Set CLICKUP_API_TOKEN on the server to load deal terms.</p>';
      return;
    }
    if (details.loading) {
      body.innerHTML = '<p class="pack-note">Loading deal terms from ClickUp.</p>';
      return;
    }
    const seen = new Set();
    const clients = (details.clients || []).filter((c) => {
      const id = c && (c.taskId || c.key);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!clients.length) {
      body.innerHTML = '<p class="pack-note">No ClickUp record for this client.</p>';
      return;
    }
    body.innerHTML = clients.map((c) => {
      const f = c.fields || {};
      const o = c.onboarding || {};
      const pages = [o.brandedLanding, o.genericLanding, o.landingPage].filter(Boolean);
      const fields = [
        row('Package', f.packLeads != null ? esc(f.packLeads + ' leads') : ''),
        row('Amount paid', f.amountPaid != null ? esc('$' + Number(f.amountPaid).toLocaleString('en-US') + (f.paidDate ? ' on ' + f.paidDate : '')) : ''),
        row('Cycle budget', f.cycleBudget != null && f.cycleBudget !== f.amountPaid ? esc('$' + Number(f.cycleBudget).toLocaleString('en-US')) : ''),
        row('Price per lead', f.pricePerLead != null ? esc('$' + f.pricePerLead) : ''),
        row('Cap', f.cap != null ? esc(f.cap + ' leads') : ''),
        row('Pace', f.leadsPerMonth || f.leadsPerDay ? esc((f.leadsPerMonth ? f.leadsPerMonth + '/month' : '') + (f.leadsPerMonth && f.leadsPerDay ? ', ' : '') + (f.leadsPerDay ? f.leadsPerDay + '/day' : '')) : ''),
        row('State', f.state || (o.states || []).join(', ')),
        row('Campaign start', o.campaignStart),
        row('Date resumed', o.dateResumed),
        row('Landing pages', pages.map((u) => '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + '</a>').join('<br>')),
        row('Onboarding', o.status),
      ].filter(Boolean).join('');
      const fallback = !c.parsed ? '<p class="pack-note">Could not parse Current terms. Raw text:</p>' : '';
      return '<div class="details-client"><p class="pack-note"><a href="' + esc(c.taskUrl || ('https://app.clickup.com/t/' + c.taskId)) + '" target="_blank" rel="noopener">ClickUp record</a>' + (c.parsed ? '' : ' · fallback') + '</p>' + fields + fallback + (c.raw ? '<pre class="details-raw">' + esc(c.raw) + '</pre>' : '') + '</div>';
    }).join('');
  }
  window.LoudrDetails = { render };
})();
