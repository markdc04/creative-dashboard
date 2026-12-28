// Admin-only Client Details. The server omits `details` for every other login.
(function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function row(label, value) {
    if (value == null || value === '') return '';
    return '<div class="details-row"><div class="details-label">' + esc(label) + '</div><div>' + value + '</div></div>';
  }
  function moneyField(n) {
    const v = Number(n);
    if (n == null || n === '' || !isFinite(v)) return '';
    return '$' + v.toLocaleString('en-US');
  }
  function render(details) {
    const el = document.getElementById('client-details');
    const body = document.getElementById('client-details-body');
    if (!el || !body) return;
    if (!details) { el.hidden = true; return; }
    el.hidden = false;
    if (!details.connected) {
      body.innerHTML = '<p class="pack-note">Deal terms are not loaded yet. They come from the client_details tab, with ClickUp as a fallback when CLICKUP_API_TOKEN is set.</p>';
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
      body.innerHTML = '<p class="pack-note">' + (details.source === 'sheet' ? 'No row in client_details yet.' : 'No ClickUp record for this client.') + '</p>';
      return;
    }
    body.innerHTML = clients.map((c) => {
      const f = c.fields || {};
      const o = c.onboarding || {};
      const pages = [o.brandedLanding, o.genericLanding, o.landingPage].filter(Boolean);
      const blankPack = f.packLeads == null && f.pricePerLead == null && f.cap == null;
      const uncapped = blankPack && (f.amountPaid != null || f.paidDate || f.signedGoal != null);
      const goal = f.signedGoal != null && isFinite(Number(f.signedGoal)) && Number(f.signedGoal) > 0
        ? Number(f.signedGoal)
        : (uncapped && c.key === 'ruy' && window.LoudrPacks && LoudrPacks.ruy ? LoudrPacks.ruy.signedGoal
          : (uncapped && c.key === 'jfine' && window.LoudrPacks && LoudrPacks.jfine ? LoudrPacks.jfine.signedGoal : null));
      const paid = moneyField(f.amountPaid);
      const budget = moneyField(f.cycleBudget);
      const price = f.pricePerLead != null && isFinite(Number(f.pricePerLead)) ? '$' + Number(f.pricePerLead).toLocaleString('en-US') : '';
      const fields = [
        row('Package', uncapped ? 'Signed cases · no lead cap' : (f.packLeads != null && isFinite(Number(f.packLeads)) ? esc(f.packLeads + ' leads') : '')),
        row('Signed-case goal', goal != null ? esc(goal + ' signed cases') : ''),
        row('Amount paid', paid ? esc(paid + (f.paidDate ? ' on ' + f.paidDate : '')) : ''),
        row('Cycle budget', budget && f.cycleBudget !== f.amountPaid ? esc(budget) : ''),
        row('Price per lead', uncapped ? 'Not priced per lead' : (price ? esc(price) : '')),
        row('Cap', uncapped ? 'None' : (f.cap != null && isFinite(Number(f.cap)) ? esc(f.cap + ' leads' + (f.capPeriod ? ' · ' + f.capPeriod : '')) : '')),
        row('Pace', f.pace || (f.leadsPerMonth || f.leadsPerDay ? ((f.leadsPerMonth ? f.leadsPerMonth + '/month' : '') + (f.leadsPerMonth && f.leadsPerDay ? ', ' : '') + (f.leadsPerDay ? f.leadsPerDay + '/day' : '')) : '')),
        row('State', f.state || (o.states || []).join(', ')),
        row('Campaign start', o.campaignStart),
        row('Date resumed', o.dateResumed),
        row('Ad budget', o.adBudget != null ? esc('$' + Number(o.adBudget).toLocaleString('en-US')) : ''),
        row('Landing pages', pages.map((u) => '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + '</a>').join('<br>')),
        row('Last invoice', (f.lastInvoiceNo || f.lastInvoiceAmount != null || f.lastInvoicePaid) ? esc((f.lastInvoiceNo || '') + (f.lastInvoiceAmount != null ? ' · $' + Number(f.lastInvoiceAmount).toLocaleString('en-US') : '') + (f.lastInvoicePaid ? ' · paid ' + f.lastInvoicePaid : '')) : ''),
        row('Last synced', c.syncedAt),
        row('Onboarding', o.status),
      ].filter(Boolean).join('');
      const source = c.source === 'sheet'
        ? '<p class="pack-note">From the client_details tab' + (c.syncedAt ? ' · Last synced ' + esc(c.syncedAt) : '') + (c.taskUrl ? ' · <a href="' + esc(c.taskUrl) + '" target="_blank" rel="noopener">ClickUp record</a>' : '') + '</p>'
        : '<p class="pack-note"><a href="' + esc(c.taskUrl || ('https://app.clickup.com/t/' + c.taskId)) + '" target="_blank" rel="noopener">ClickUp record</a>' + (c.parsed ? '' : ' · fallback') + '</p>';
      const fallback = c.source !== 'sheet' && !c.parsed ? '<p class="pack-note">Could not parse Current terms. Raw text:</p>' : '';
      return '<div class="details-client">' + source + fields + fallback + (c.raw ? '<pre class="details-raw">' + esc(c.raw) + '</pre>' : '') + '</div>';
    }).join('');
  }
  window.LoudrDetails = { render };
})();
