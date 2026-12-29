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

  // Walker Agency's Washington campaign. Sasooness budgets the whole day from this date on,
  // with no end date. Earlier days stay A÷B×C (Sasooness's share of the leads it was sent).
  const WALKER_WA_CAMPAIGN_ID = '24028653524';
  const WALKER_WA_CAMPAIGN_NAME = 'WAGENCY - WA - YT - LF - 07 14 26';
  const WALKER_WA_FULL_FROM = '2026-12-03';
  const WALKER_WA_FULL_NOTE = '100% Sasooness-budgeted from Dec 3';
  function isWalkerWaCampaign(campaignId, name) {
    return campaignId === WALKER_WA_CAMPAIGN_ID || name === WALKER_WA_CAMPAIGN_NAME;
  }
  // A Sasoones (WA) row, or a lead built from one. Agency 11 is this campaign even when the
  // UTM campaign cell is blank (Helen Vale). Lead Prosper rows are not this campaign.
  function isWagencySource(row) {
    if (!row) return false;
    const source = String(row.contactSource || row['Contact Source'] || '');
    const utm = String(row.utmCampaign || row['UTM Campaign'] || row.campaignId || '').trim();
    return /agency\s*11/i.test(source) || utm === WALKER_WA_CAMPAIGN_ID;
  }
  function isWalkerWaFullDay(row) {
    if (!row || !row.date || row.date < WALKER_WA_FULL_FROM) return false;
    return isWalkerWaCampaign(row.campaignId, row.name || row.campaign);
  }
  // Take the A÷B×C rows off this campaign from WALKER_WA_FULL_FROM on, so the full-day
  // amount below does not sit on top of a share for the same day.
  function dropWalkerWaFullDays(result) {
    const days = ((result && result.days) || []).filter((d) => !isWalkerWaFullDay(d));
    return { days, total: days.reduce((a, d) => a + (d.deduct || 0), 0) };
  }
  // One row per day of this campaign's spend from WALKER_WA_FULL_FROM. `from`/`to` limit the
  // dashboard range. shareOf(date) is 1 for all time; on an invoice it is that invoice's
  // fraction of the day's leads, and 0 when the day has no leads (those days stay in all time).
  function walkerWaFullSpend(walker, opts) {
    const o = opts || {};
    const shareOf = o.shareOf || function () { return 1; };
    const nameOf = new Map(((walker && walker.campaigns) || []).map((c) => [c.campaignId, c.name || '']));
    const byDate = new Map();
    for (const r of (walker && walker.spendDaily) || []) {
      const name = nameOf.get(r.campaignId) || '';
      if (!isWalkerWaCampaign(r.campaignId, name)) continue;
      if (!r.date || r.date < WALKER_WA_FULL_FROM) continue;
      if (o.from && r.date < o.from) continue;
      if (o.to && r.date > o.to) continue;
      const cur = byDate.get(r.date) || { date: r.date, campaignId: r.campaignId, name: name || WALKER_WA_CAMPAIGN_NAME, spend: 0 };
      cur.spend += r.spend || 0;
      byDate.set(r.date, cur);
    }
    const countOf = o.counts || function () { return { generated: 0, sent: 0 }; };
    const days = [];
    for (const d of byDate.values()) {
      if (!(d.spend > 0)) continue;
      const share = shareOf(d.date);
      if (!(share > 0)) continue;
      const count = countOf(d.date) || { generated: 0, sent: 0 };
      const generated = count.generated || 0;
      const sent = count.sent || 0;
      // Spend stays the whole day (times an invoice's lead share). Cost per lead is that
      // day's spend divided by leads the campaign generated, not A÷B×C.
      days.push({
        date: d.date, campaignId: d.campaignId, campaign: d.name, name: d.name,
        spend: d.spend, walkerLeads: generated, n: sent,
        cpl: generated > 0 ? d.spend / generated : 0, deduct: d.spend * share, full: true,
      });
    }
    days.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return { days, total: days.reduce((a, d) => a + d.deduct, 0) };
  }

  // Agency (AZ) $75,000 invoices, spent down in order. Each is $48,750 ad budget (65%) and a
  // flat $26,250 marketing fee (35% of the invoice, not of spend). The Sasooness page and
  // /overview both call agencyInvoices, so they close the same invoice on the same day.
  // `spendRows` is one amount per campaign-day: Arizona's own ads AND Sasooness's Lead Prosper /
  // WAGENCY AZ share (the partner deduction). Pass the share as `spend`, or as `deduct` when
  // spend is omitted. The day an invoice's $48,750 is used up, the next starts the following
  // day and the overspend carries in. Invoice #1367 fills Oct 1–Nov 11. Invoice #1381 fills
  // Nov 12–Dec 14. Whop #00000023 starts Dec 15 and stays open, with a 188-lead target.
  const AGENCY_INVOICE_FROM = '2026-10-01';
  const FEE_SHARE = 0.35;
  const AGENCY_AD_BUDGET = 48750;
  const AGENCY_MARKETING_FEE = 26250;
  const AGENCY_INVOICES = [
    { label: 'Invoice #1367', total: 75000, budget: AGENCY_AD_BUDGET, fee: AGENCY_MARKETING_FEE },
    { label: 'Invoice #1381', total: 75000, budget: AGENCY_AD_BUDGET, fee: AGENCY_MARKETING_FEE },
    { label: 'Whop #00000023', total: 75000, budget: AGENCY_AD_BUDGET, fee: AGENCY_MARKETING_FEE, leadCap: 188 },
  ];
  function addDaysIso(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function agencySpendAmount(r) {
    if (!r) return 0;
    if (r.spend != null && r.spend !== '') return +r.spend || 0;
    return +r.deduct || 0;
  }
  function agencyBudgetOf(inv) {
    return inv.budget != null ? inv.budget : inv.total * (1 - FEE_SHARE);
  }
  function agencyFeeOf(inv) {
    return inv.fee != null ? inv.fee : inv.total * FEE_SHARE;
  }
  function agencyInvoices(spendRows, asOf) {
    const byDay = new Map();
    for (const r of spendRows || []) {
      if (!r || !r.date || r.date < AGENCY_INVOICE_FROM || (asOf && r.date > asOf)) continue;
      const amount = agencySpendAmount(r);
      if (!(amount > 0)) continue;
      byDay.set(r.date, (byDay.get(r.date) || 0) + amount);
    }
    const out = [];
    let i = 0, spent = 0, from = AGENCY_INVOICE_FROM, carried = 0;
    const cur = () => AGENCY_INVOICES[Math.min(i, AGENCY_INVOICES.length - 1)];
    const push = (usedUpOn) => {
      const spec = cur();
      const budget = agencyBudgetOf(spec);
      out.push({
        label: spec.label, total: spec.total, index: i, from, usedUpOn, carriedIn: carried,
        spent, budget, left: budget - spent, fee: agencyFeeOf(spec),
        leadCap: spec.leadCap == null ? null : spec.leadCap,
      });
    };
    for (const d of [...byDay.keys()].sort()) {
      spent += byDay.get(d);
      const budget = agencyBudgetOf(cur());
      if (spent >= budget && i < AGENCY_INVOICES.length - 1) {
        push(d);
        carried = spent - budget;
        spent = carried;
        i++;
        from = addDaysIso(d, 1);
      }
    }
    if (asOf >= from) push(null);
    return out;
  }
  // Quick-filter rows for the Agency (AZ) date dropdown. A closed invoice ends the day its
  // budget was used up. The open one ends on `today` and is marked ongoing.
  function agencyInvoiceRanges(invoices, today) {
    const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    const md = (iso) => Number(String(iso).slice(5, 7)) + '/' + Number(String(iso).slice(8, 10));
    return (invoices || []).map((inv, idx) => {
      const filling = !inv.usedUpOn;
      const end = filling ? today : inv.usedUpOn;
      const n = idx + 1;
      return {
        key: 'azinv' + n, start: inv.from, end, filling, invoice: inv,
        label: ordinal(n) + ' invoice (' + md(inv.from) + ' – ' + md(end) + (filling ? ', ongoing' : '') + ')',
      };
    });
  }
  // The Marketing Fee tile. Null when no invoice has started, so the caller can use the
  // pre-September contract instead. `spendRows` is own ads plus the Lead Prosper share.
  function agencyInvoiceFee(spendRows, asOf) {
    if (!asOf || asOf < AGENCY_INVOICE_FROM) return null;
    const list = agencyInvoices(spendRows, asOf);
    const inv = list[list.length - 1];
    if (!inv) return null;
    return {
      fee: inv.fee, label: inv.label, from: inv.from, left: inv.left, budget: inv.budget,
      carriedIn: inv.carriedIn, spent: inv.spent, leadCap: inv.leadCap, usedUpOn: inv.usedUpOn,
    };
  }

  // Shared PA campaign "W2 PA - General (including KM)". CPL that day is spend
  // divided by KM leads + J Fine real leads + PA overflow leads. KM and J Fine
  // each keep CPL times their own leads. Overflow spend belongs to Walker PPL.
  // A day with no J Fine leads and no overflow stays 100% KM. `who` is 'km',
  // 'jfine', or 'overflow'.
  const PA_SHARED_CAMPAIGN_ID = '23755558220';
  const PA_SHARED_CAMPAIGN_NAME = 'W2 PA - General (including KM) - 04 15 26';
  function countOf(v) { return Math.max(0, Number(v) || 0); }
  function asDateMap(src) {
    if (src instanceof Map) return src;
    return new Map(Object.entries(src || {}));
  }
  function paLeadShare(kmLeads, jfineLeads, who, overflowLeads) {
    const km = countOf(kmLeads);
    const jf = countOf(jfineLeads);
    const ov = countOf(overflowLeads);
    const total = km + jf + ov;
    if (who === 'jfine') {
      if (!(jf > 0) || !(total > 0)) return 0;
      return jf / total;
    }
    if (who === 'overflow') {
      if (!(ov > 0) || !(total > 0)) return 0;
      return ov / total;
    }
    if (!(jf > 0) && !(ov > 0)) return 1;
    return total > 0 ? km / total : 0;
  }
  function paSharedSpend(paSpendDaily, kmLeadsDaily, jfineLeadsByDate, who, overflowLeadsByDate) {
    const kmByDate = new Map();
    for (const r of kmLeadsDaily || []) {
      if (r && r.date) kmByDate.set(r.date, (kmByDate.get(r.date) || 0) + (r.leads || 0));
    }
    const jfMap = asDateMap(jfineLeadsByDate);
    const ovMap = asDateMap(overflowLeadsByDate);
    return (paSpendDaily || []).map((r) => {
      const share = paLeadShare(kmByDate.get(r.date) || 0, jfMap.get(r.date) || 0, who, ovMap.get(r.date) || 0);
      return { date: r.date, spend: Math.round((r.spend || 0) * share * 100) / 100, campaignId: r.campaignId || PA_SHARED_CAMPAIGN_ID };
    });
  }

  return {
    sharedCampaignSpend, bryanSkip, isWaOwnSpend, agencyInvoices, agencyInvoiceRanges, agencyInvoiceFee,
    PA_SHARED_CAMPAIGN_ID, PA_SHARED_CAMPAIGN_NAME, paLeadShare, paSharedSpend,
    AGENCY_INVOICES, WA_OWN_FROM, AGENCY_INVOICE_FROM,
    WALKER_WA_CAMPAIGN_ID, WALKER_WA_CAMPAIGN_NAME, WALKER_WA_FULL_FROM, WALKER_WA_FULL_NOTE,
    isWalkerWaCampaign, isWagencySource, isWalkerWaFullDay, dropWalkerWaFullDays, walkerWaFullSpend,
  };
});
