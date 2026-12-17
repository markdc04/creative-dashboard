// One line per prepaid pack or scheduled renewal. Delivered counts are not stored
// here. They are computed from each dashboard's own leads.
//
// Ruy's first pack stays closed: 50 leads at $500, filled from leads before
// Dec 8, 2026. The current cycle started that day (the second order). On
// Dec 17 it stopped being another 50-lead pack. client_details leaves
// pack_leads, price_per_lead, cap, and cap_period blank. Leads from the cycle
// start keep counting with no cap, and the goal is 7 signed cases. Revenue for
// the cycle is the $25,000 order, not a per-lead price. The card charge was
// $25,750; the order value used for revenue and budget is $25,000.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LoudrPacks = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function finite(n) {
    if (n == null || n === '') return null;
    const v = typeof n === 'number' ? n : Number(n);
    return isFinite(v) ? v : null;
  }
  function inWindow(date, range) {
    const start = range && range.start;
    const end = range && range.end;
    if (!date) return !start && !end;
    if (start && date < start) return false;
    if (end && date > end) return false;
    return true;
  }
  return {
    ruy: {
      orderAmount: 25000,
      cardAmount: 25750,
      paidDate: '2026-12-08',
      cycleStart: '2026-12-08',
      signedGoal: 7,
      // Closed pack only. Leads on or after cycleStart are not sliced into this.
      priorPacks: [
        { n: 1, size: 50, price: 500 },
      ],
    },
    bryan: {
      from: '2026-11-16',
      renewalNote: 'Renewal scheduled: January 2027',
    },
    sasoonessWa: {
      from: '2026-09-21',
      size: 50,
      price: 425,
      // Total leads each invoice holds, in order. An invoice past the end of this
      // list uses `size` (50), not the last entry. Invoice 3 is 66: 50 billable
      // leads plus the 16 replacements invoices 1 and 2 owe. Those replacements
      // stay inside invoice 3. Invoice 4 starts at the next lead (global #167).
      invoiceCapacity: [50, 50, 66],
    },
    // Billable target stays `size`. Capacity is the bucket width, which is wider
    // only while invoice 3 is absorbing the 16 owed replacements.
    waInvoiceSpec: function (index) {
      const cfg = this.sasoonessWa;
      const list = cfg.invoiceCapacity;
      const capacity = list && index >= 0 && index < list.length && list[index] != null
        ? list[index]
        : cfg.size;
      return { billableTarget: cfg.size, capacity: capacity };
    },
    // `sorted` is already the WA leads in received order. No empty trailing invoice.
    chunkSasoonessWa: function (sorted) {
      const chunks = [];
      const leads = sorted || [];
      let offset = 0;
      for (let idx = 0; offset < leads.length; idx++) {
        const spec = this.waInvoiceSpec(idx);
        chunks.push({
          invoiceNumber: idx + 1,
          billableTarget: spec.billableTarget,
          capacity: spec.capacity,
          leads: leads.slice(offset, offset + spec.capacity),
        });
        offset += spec.capacity;
      }
      return chunks;
    },
    // Revenue is $price × billable leads only. Replacement slots past billableTarget
    // do not add revenue. Budget left is the invoice amount minus that revenue.
    sasoonessInvoiceBudget: function (leadCount, billableTarget, price, invoiceAmount) {
      const billable = Math.min(leadCount, billableTarget);
      const revenue = price * billable;
      return { leads: billable, revenue: revenue, left: invoiceAmount - revenue };
    },
    // How many of each invoice's leads arrived on each day. A shared day is split
    // by these counts, so a lead that stays in invoice 3 keeps that day's spend there.
    invoiceLeadCounts: function (invoices) {
      const byDate = new Map();
      for (const inv of invoices || []) {
        for (const l of inv.leads || []) {
          if (!l.createdDate) continue;
          let row = byDate.get(l.createdDate);
          if (!row) { row = { total: 0, byInv: new Map() }; byDate.set(l.createdDate, row); }
          row.total++;
          row.byInv.set(inv.invoiceNumber, (row.byInv.get(inv.invoiceNumber) || 0) + 1);
        }
      }
      return byDate;
    },
    // Lead days split by the counts above. A day with spend and no leads belongs to
    // the invoice whose range covers it (the open one, when it is still filling).
    invoiceSpendShare: function (date, invoiceNumber, counts, ranges) {
      const row = counts && counts.get(date);
      if (row && row.total) return (row.byInv.get(invoiceNumber) || 0) / row.total;
      const covering = [];
      for (const r of ranges || []) {
        if (r.start && date >= r.start && date <= r.end) covering.push(r);
      }
      if (!covering.length) return 0;
      return covering[covering.length - 1].invoiceNumber === invoiceNumber ? 1 : 0;
    },
    // Blank pack_leads, price_per_lead, and cap: a signed-case client with no lead cap.
    // A missing terms object is blank too, so a dashboard does not fall back to a 50-lead pack.
    isBlankPack: function (fields) {
      if (!fields) return true;
      return fields.packLeads == null && fields.pricePerLead == null && fields.cap == null;
    },
    // Width of a goal bar, 0–100. No goal, a zero goal, or a non-number returns null
    // so the bar is left out instead of drawing NaN% or dividing by zero.
    barPercent: function (done, goal) {
      const d = finite(done);
      const g = finite(goal);
      if (d == null || g == null || g <= 0) return null;
      return Math.max(0, Math.min(100, Math.round((d / g) * 100)));
    },
    // Counts and money for Ruy. `range` filters which leads contribute revenue.
    // The signed-case goal and budget left are the whole cycle, not the range.
    // Cycle leads are never sliced at 50. The order is booked once, on its paid
    // date. A range that has cycle leads but not that date does not invent a
    // per-lead price and does not report revenue as $0.
    ruyFigures: function (allLeads, range) {
      const cfg = this.ruy;
      const all = (allLeads || []).filter((l) => l && l.createdDate);
      const prior = all.filter((l) => l.createdDate < cfg.cycleStart).slice().sort((a, b) => (
        String(a.createdDate).localeCompare(String(b.createdDate))
        || String(a.email || '').localeCompare(String(b.email || ''))
        || String(a.name || '').localeCompare(String(b.name || ''))
        || String(a.phone || '').localeCompare(String(b.phone || ''))
      ));
      const slots = [];
      for (const p of cfg.priorPacks) {
        for (let i = 0; i < p.size; i++) slots.push(p.price);
      }
      let priorRevenue = 0;
      let priorBilled = 0;
      prior.forEach((l, i) => {
        if (i >= slots.length) return;
        if (!inWindow(l.createdDate, range)) return;
        priorRevenue += slots[i];
        priorBilled++;
      });
      const cycle = all.filter((l) => l.createdDate >= cfg.cycleStart);
      const cycleInRange = cycle.filter((l) => inWindow(l.createdDate, range));
      const signedOf = (rows) => rows.filter((l) => l.status === 'Signed').length;
      const cycleSigned = signedOf(cycle);
      const goal = cfg.signedGoal;
      const remainingCases = goal > 0 ? Math.max(0, goal - cycleSigned) : null;
      const paidInRange = inWindow(cfg.paidDate, range);
      const orderIncluded = paidInRange && finite(cfg.orderAmount) != null;
      const orderOutsideRange = cycleInRange.length > 0 && !paidInRange;
      let revenue = priorRevenue + (orderIncluded ? cfg.orderAmount : 0);
      if (orderOutsideRange && priorRevenue === 0) revenue = null;
      const budgetLeft = goal > 0 && finite(cfg.orderAmount) != null
        ? cfg.orderAmount * remainingCases / goal
        : null;
      const parts = [];
      if (priorBilled) parts.push('Pack 1 $' + (cfg.priorPacks[0] ? cfg.priorPacks[0].price : 0) + ' × ' + priorBilled);
      if (orderIncluded) parts.push('$' + cfg.orderAmount.toLocaleString('en-US') + ' order · ' + goal + ' signed-case goal');
      const revenueNote = revenue == null
        ? 'No per-lead price. The $' + cfg.orderAmount.toLocaleString('en-US') + ' order was paid ' + cfg.paidDate + '.'
        : (parts.join(' · ') || 'Signed-case order');
      return {
        priorLeads: prior.length,
        priorBilled,
        priorRevenue,
        cycleLeads: cycle.length,
        cycleLeadsInRange: cycleInRange.length,
        cycleSigned,
        cycleSignedInRange: signedOf(cycleInRange),
        signedGoal: goal,
        remainingCases,
        goalReached: goal > 0 && cycleSigned >= goal,
        orderAmount: cfg.orderAmount,
        paidDate: cfg.paidDate,
        cycleStart: cfg.cycleStart,
        orderIncluded,
        orderOutsideRange,
        revenue,
        budgetLeft,
        revenueNote,
        pricePerLead: null,
      };
    },
    ruyPackLine: function (leads) {
      const figures = this.ruyFigures(leads, { start: null, end: null });
      const cfg = this.ruy;
      const cap = cfg.priorPacks.reduce((a, p) => a + p.size, 0);
      const history = (figures.priorLeads >= cap ? 'Pack 1 completed at ' + cap + '. ' : '')
        + 'From ' + cfg.cycleStart + ': ' + figures.cycleLeads + ' leads, no lead cap.';
      return {
        key: 'ruy',
        mode: 'signed-cases',
        label: 'Signed cases',
        purchased: null,
        delivered: figures.cycleLeads,
        leadCount: figures.cycleLeads,
        signed: figures.cycleSigned,
        signedGoal: figures.signedGoal,
        remaining: figures.remainingCases,
        over: 0,
        complete: false,
        goalReached: figures.goalReached,
        renewal: false,
        renewalNote: '',
        renewalWhy: '',
        pace: '',
        pricePerLead: null,
        orderAmount: figures.orderAmount,
        cycleStart: figures.cycleStart,
        history,
      };
    },
    // Any client_details row with those three fields blank. `goal` is optional:
    // Ruy has 7, J Fine does not. Nothing here divides by pack size or price.
    signedCaseView: function (fields, counts, goal) {
      const f = fields || {};
      const blank = f.packLeads == null && f.pricePerLead == null && f.cap == null;
      const leads = counts && finite(counts.leads) != null ? finite(counts.leads) : null;
      const signed = counts && finite(counts.signed) != null ? finite(counts.signed) : null;
      const fromFields = finite(f.signedGoal);
      const g = finite(goal) != null && finite(goal) > 0 ? finite(goal) : (fromFields != null && fromFields > 0 ? fromFields : null);
      const order = finite(f.amountPaid);
      const remaining = g != null && signed != null ? Math.max(0, g - signed) : null;
      return {
        mode: 'signed-cases',
        uncapped: blank,
        leadCount: leads,
        delivered: leads,
        purchased: null,
        signed,
        signedGoal: g,
        remaining,
        pricePerLead: null,
        orderAmount: order,
        renewal: false,
        complete: false,
        goalReached: g != null && signed != null && signed >= g,
        renewalWhy: '',
        progress: g != null && signed != null ? Math.min(1, signed / g) : null,
      };
    },
    signedCaseDisplay: function (line) {
      const signed = line && finite(line.signed);
      const goal = line && finite(line.signedGoal);
      const leads = line && finite(line.leadCount != null ? line.leadCount : line.delivered);
      const hasGoal = signed != null && goal != null && goal > 0;
      const remaining = hasGoal ? Math.max(0, goal - signed) : null;
      return {
        title: hasGoal ? ('Signed cases: ' + signed + ' / ' + goal) : 'Signed cases',
        leadsLabel: leads != null ? (leads + ' leads · no cap') : 'No lead cap',
        remainingLabel: remaining == null ? '' : (remaining === 0 ? 'Goal reached' : remaining + ' still needed'),
        barPercent: hasGoal ? this.barPercent(signed, goal) : null,
        renewal: false,
        alert: '',
        pricePerLead: null,
      };
    },
  };
});
