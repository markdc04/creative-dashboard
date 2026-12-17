// One line per prepaid pack or scheduled renewal. Delivered counts are not stored
// here. They are computed from each dashboard's own leads.
//
// Ruy pack 2 is the same 50 leads at $500 as pack 1. The tracker and the Ruy
// sheet still describe a single pack of 50. Mark said the second pack is already
// paid, and no source showed a different size or start date.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LoudrPacks = api;
})(typeof self !== 'undefined' ? self : this, function () {
  return {
    ruy: {
      price: 500,
      packs: [
        { n: 1, size: 50 },
        { n: 2, size: 50 },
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
  };
});
