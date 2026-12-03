// The spend split each client page uses. The Overview calls this same function, and the
// Bryan, Ruy, and Sasooness pages call it too, so a lead cannot be priced two different ways.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ClientMath = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // Bryan's page does not charge a free replacement, or these days a media buyer marked as
  // not Bryan's. Every other delivered lead still costs its share of that day's campaign.
  function bryanSkip(l) {
    const d = l.createdDate;
    return !!l.replacement
      || d === '2026-10-07'
      || d === '2026-10-13' || d === '2026-10-14' || d === '2026-10-15'
      || d === '2026-10-18' || d === '2026-10-19';
  }

  // leads: the page's lead list. walker: { campaigns, spendDaily, leadsDaily }.
  // floorAtSent true (Bryan, Ruy): a lead is never charged more than that day's spend.
  // floorAtSent false (Sasooness): a day with no Walker lead total is not charged.
  function sharedCampaignSpend(leads, walker, opts) {
    const o = opts || {};
    const dateOf = o.dateOf || ((l) => (l.origin && l.origin.walkerDate) || l.createdDate);
    const floor = o.floorAtSent !== false;
    const sent = new Map();
    for (const l of leads || []) {
      const origin = l.origin;
      if (!origin || !origin.campaignId || !l.createdDate) continue;
      if (o.skip && o.skip(l)) continue;
      const date = dateOf(l);
      if (!date) continue;
      const key = origin.campaignId + '|' + date;
      sent.set(key, (sent.get(key) || 0) + 1);
    }
    const spendDaily = (walker && walker.spendDaily) || [];
    const leadsDaily = (walker && walker.leadsDaily) || [];
    const nameOf = new Map(((walker && walker.campaigns) || []).map((c) => [c.campaignId, c.name]));
    const days = [...sent.entries()].map(([key, n]) => {
      const bar = key.indexOf('|');
      const campaignId = key.slice(0, bar);
      const date = key.slice(bar + 1);
      const spend = spendDaily.filter((r) => r.campaignId === campaignId && r.date === date).reduce((a, r) => a + (r.spend || 0), 0);
      const day = leadsDaily.filter((r) => r.campaignId === campaignId && r.date === date);
      const sum = (k) => day.reduce((a, r) => a + (r[k] || 0), 0);
      const logged = sum('leads');
      const walkerLeads = floor ? Math.max(logged, n) : logged;
      const cpl = walkerLeads > 0 ? spend / walkerLeads : 0;
      return {
        campaignId, date, n, spend, walkerLeads, cpl, deduct: n * cpl,
        name: nameOf.get(campaignId) || campaignId,
        split: { walker: sum('walker'), bryan: sum('bryan'), ruy: sum('ruy') },
      };
    }).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return { days, total: days.reduce((a, d) => a + d.deduct, 0) };
  }

  // Washington's own Google campaign is PPL from this day. Before it, that spend is Arizona's.
  const WA_OWN_FROM = '2026-11-13';
  function isWaOwnSpend(r) { return /\bWA\b/.test(r.campaign || '') && r.date >= WA_OWN_FROM; }

  // Agency (AZ) invoices, the same list the Sasooness page spends down. The fee on the page
  // is the open invoice's 35%, not 35% of spend and not every invoice added together.
  const AGENCY_INVOICE_FROM = '2026-10-01';
  const FEE_SHARE = 0.35;
  const AGENCY_INVOICES = [
    { label: 'Invoice 1', total: 75000 },
    { label: 'Invoice #1381', total: 75000 },
  ];
  function addDaysIso(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function agencyInvoices(ownRows, asOf) {
    const byDay = new Map();
    for (const r of ownRows || []) {
      if (!r.date || r.date < AGENCY_INVOICE_FROM || r.date > asOf) continue;
      byDay.set(r.date, (byDay.get(r.date) || 0) + (r.spend || 0));
    }
    const out = [];
    let i = 0, spent = 0, from = AGENCY_INVOICE_FROM, carried = 0;
    const cur = () => AGENCY_INVOICES[Math.min(i, AGENCY_INVOICES.length - 1)];
    for (const d of [...byDay.keys()].sort()) {
      spent += byDay.get(d);
      const budget = cur().total * (1 - FEE_SHARE);
      if (spent >= budget && i < AGENCY_INVOICES.length - 1) {
        out.push({ label: cur().label, from, fee: cur().total * FEE_SHARE });
        carried = spent - budget;
        spent = carried;
        i++;
        from = addDaysIso(d, 1);
      }
    }
    if (asOf >= from) out.push({ label: cur().label, from, fee: cur().total * FEE_SHARE });
    return out;
  }
  // The Marketing Fee tile. Null when no invoice has started, so the caller can use the
  // pre-September contract instead.
  function agencyInvoiceFee(ownRows, asOf) {
    if (!asOf || asOf < AGENCY_INVOICE_FROM) return null;
    const list = agencyInvoices(ownRows, asOf);
    const inv = list[list.length - 1];
    return inv ? { fee: inv.fee, label: inv.label } : null;
  }

  return { sharedCampaignSpend, bryanSkip, isWaOwnSpend, agencyInvoiceFee, WA_OWN_FROM, AGENCY_INVOICE_FROM };
});
