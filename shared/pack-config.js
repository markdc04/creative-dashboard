// One line per prepaid pack or scheduled renewal. Delivered counts are not stored
// here. They are computed from each dashboard's own leads.
//
// Ruy's invoices follow the Ruy Mireles Lead Pack Tracker, not a date cutoff.
// Pack 01 is the 1st Invoice (closed, fixed $25,000). Pack 02 is the
// 2nd Invoice: no lead cap, 7 signed cases, and the $25,000 order (the card
// charge was $25,750; revenue and budget use $25,000). client_details leaves
// pack_leads, price_per_lead, cap, and cap_period blank.
//
// Pack 02 is locked as the 2nd Invoice: the 50 Pack 02 leads plus Santiago
// Saiz (P03-002), 7 signed cases, ad spend fixed at $9,949.89. Pack 01 spend
// is locked at $8,596.09. Pack 03 and later overflow tabs are the open
// signed-case invoice. A later invoice still splits after every 7 signed
// cases. Pack 03 spend is all-time Daily Ad Spend minus the two locked packs.
//
// Leads that have no tracker tag (the unit fixtures, or a poll before the
// tracker loads) still use the old Dec 8, 2026 cutoff. That path is only a
// fallback. Live leads are tagged in ruy.js, and a date window is not used
// as a stand-in for invoice membership: Pack 01 and Pack 02 share days.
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
  function normEmail(v) {
    return String(v || '').trim().toLowerCase();
  }
  function ruyLeadKey(l) {
    return [l && l.leadId, l && (l.createdDate || l.date), l && l.email, l && l.phone, l && l.name].map((v) => String(v || '')).join('|');
  }
  function ruyLeadOrder(a, b) {
    return String((a && (a.createdDate || a.date)) || '').localeCompare(String((b && (b.createdDate || b.date)) || ''))
      || String((a && a.leadId) || '').localeCompare(String((b && b.leadId) || ''))
      || String((a && a.email) || '').localeCompare(String((b && b.email) || ''))
      || String((a && a.name) || '').localeCompare(String((b && b.name) || ''));
  }
  // Split a fixed invoice amount across its leads in cents so any subset of
  // those leads adds back to the same total. The extra cent goes to the
  // earliest leads in date, lead-id, email, name order.
  function allocateFixedAmount(leads, amount) {
    const shares = new Map();
    const sorted = (leads || []).slice().sort(ruyLeadOrder);
    const n = sorted.length;
    if (!n || !(amount > 0)) return shares;
    const cents = Math.round(amount * 100);
    const base = Math.floor(cents / n);
    let rem = cents - base * n;
    for (const lead of sorted) {
      const extra = rem > 0 ? 1 : 0;
      if (rem > 0) rem--;
      shares.set(ruyLeadKey(lead), (base + extra) / 100);
    }
    return shares;
  }
  function sumShares(leads, shares) {
    let cents = 0;
    for (const lead of leads || []) cents += Math.round((shares.get(ruyLeadKey(lead)) || 0) * 100);
    return cents / 100;
  }
  function phone10(v) {
    const d = String(v || '').replace(/\D/g, '');
    return d.length >= 10 ? d.slice(-10) : '';
  }
  function normName(v) {
    return String(v || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  }
  function leadSeq(id) {
    const m = /^P\d+-(\d+)$/i.exec(id || '');
    return m ? Number(m[1]) : 0;
  }
  function byReceived(a, b) {
    return String(a.createdDate || '').localeCompare(String(b.createdDate || ''))
      || (leadSeq(a.leadId) - leadSeq(b.leadId))
      || String(a.leadId || '').localeCompare(String(b.leadId || ''))
      || String(a.email || '').localeCompare(String(b.email || ''))
      || String(a.name || '').localeCompare(String(b.name || ''));
  }
  // "Moved to Pack 02 as P02-045" has left this pack. "moved from Pack 01" stays.
  function ruyMovedAway(note) {
    return /moved\s+to\s+pack\s*0*\d+/i.test(note || '');
  }
  function ruyInvoiceLabel(n) {
    const v = n % 100;
    const suffix = (v >= 11 && v <= 13) ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    return n + suffix + ' Invoice';
  }
  // The attribute selector for the Invoices optgroup. One pair of brackets.
  function ruyInvoiceGroupSelector() {
    return 'optgroup[data-invoices]';
  }
  function invoiceFromRange(range) {
    if (!range) return null;
    const direct = Number(range.invoice);
    if (direct >= 1) return direct;
    const m = /^inv(\d+)$/.exec(range.key || '');
    return m ? Number(m[1]) : null;
  }
  function splitAtSignedGoal(leads, goal) {
    const segments = [];
    let cur = [];
    let signed = 0;
    for (const lead of leads) {
      cur.push(lead);
      if (lead.signed) signed++;
      if (goal > 0 && signed >= goal) {
        segments.push(cur);
        cur = [];
        signed = 0;
      }
    }
    if (cur.length) segments.push(cur);
    return segments;
  }
  // Signed-case invoices follow received order across overflow pack tabs.
  // A later Pack NN tab does not start a new invoice by itself.
  function byReceivedThenPack(a, b) {
    return String(a.createdDate || '').localeCompare(String(b.createdDate || ''))
      || ((a.pack || 0) - (b.pack || 0))
      || (leadSeq(a.leadId) - leadSeq(b.leadId))
      || String(a.leadId || '').localeCompare(String(b.leadId || ''))
      || String(a.email || '').localeCompare(String(b.email || ''))
      || String(a.name || '').localeCompare(String(b.name || ''));
  }
  function signedCaseInvoicesFromLeads(leads, goal, startNumber) {
    const invoices = [];
    let number = startNumber;
    for (const seg of splitAtSignedGoal(leads, goal)) {
      const signed = seg.filter((l) => l.signed).length;
      invoices.push({
        number, kind: 'signed-cases', pack: seg[0] ? seg[0].pack : null, signedGoal: goal, open: signed < goal,
        leads: seg.map((l) => Object.assign({}, l, {
          invoice: number, kind: 'signed-cases', signedGoal: goal, pack: l.pack,
        })),
      });
      number++;
    }
    return invoices;
  }
  return {
    ruy: {
      orderAmount: 25000,
      // Closed 1st Invoice. Revenue is this fixed amount, not a per-lead price.
      invoice1Amount: 25000,
      cardAmount: 25750,
      paidDate: '2026-12-08',
      cycleStart: '2026-12-08',
      signedGoal: 7,
      // Closed pack only. Leads on or after cycleStart are not sliced into this.
      priorPacks: [
        { n: 1, size: 50, price: 500 },
      ],
      // Approved Dec 30, 2026. Pack 02 stays closed at these figures.
      lockedSpend: { 1: 8596.09, 2: 9949.89 },
      lockedSecondLeadIds: ['P03-002'],
      // Public Lead Pack Tracker. Tabs named "Pack 01 - Nov16" are discovered
      // at poll time; these gids are only the fallback if that page is down.
      trackerDocId: '1v7FaR0Ej-1kS_uuEKKT7UMgKE5mwJDcIuu8Ya9cFy9I',
      fallbackPackTabs: [
        { gid: '972045308', title: 'Pack 01 - Nov16' },
        { gid: '63762675', title: 'Pack 02 - Dec11' },
      ],
    },
    bryan: {
      from: '2026-11-16',
      renewalNote: 'Renewal scheduled: January 2027',
    },
    // J Fine Law Group (PA). Signed-case order: 6 cases at $3,000, $19,100 wired
    // 2026-12-09. pack_leads, price_per_lead, and cap stay blank — no lead cap.
    // Pack 01 is the 1st Invoice. Overflow Pack tabs stay on the open invoice
    // until it reaches 6 signed cases. A new invoice opens only after that
    // 6th signed case, when later leads arrive.
    jfine: {
      orderAmount: 19100,
      paidDate: '2026-12-09',
      cycleStart: '2026-12-09',
      signedGoal: 6,
      pricePerCase: 3000,
      trackerDocId: '1NvjpvWARTYca8AuoMX9PTc4aHpw6nXmWdJVvrpjVBl8',
      fallbackPackTabs: [
        { gid: '972045308', title: 'Pack 01 - Dec26' },
      ],
      campaignId: '23755558220',
      campaignName: 'W2 PA - General (including KM) - 04 15 26',
    },
    // Qualified-leads PPL: 50 GA leads at $412. Each Pack NN tab is the next invoice.
    henningsen: {
      packSize: 50,
      pricePerLead: 412,
      orderAmount: 20600,
      paidDate: '2026-12-07',
      cycleStart: '2026-12-21',
      cycleDays: 28,
      dailyCap: 2,
      weeklyCap: 13,
      trackerDocId: '1Ulfto-Vrc1zqQuQKcdeanqpOOjHryd3J9Fj26h58uCI',
      fallbackPackTabs: [
        { gid: '972045308', title: 'Pack 01 - Dec26' },
      ],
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
    ruyMovedAway: ruyMovedAway,
    ruyInvoiceLabel: ruyInvoiceLabel,
    ruyInvoiceGroupSelector: ruyInvoiceGroupSelector,
    // Pack tabs in number order. A title that is not "Pack NN …" is ignored.
    ruyPackNumber: function (title) {
      const m = /^Pack\s+0*(\d+)\b/i.exec(String(title || '').trim());
      return m ? Number(m[1]) : null;
    },
    jfinePackNumber: function (title) {
      return this.ruyPackNumber(title);
    },
    henningsenPackNumber: function (title) {
      return this.ruyPackNumber(title);
    },
    henningsenInvoiceLabel: function (n, packTitle) {
      const pack = packTitle || ('Pack ' + String(n).padStart(2, '0'));
      return ruyInvoiceLabel(n) + ' (' + pack.replace(/\s+-\s+.*$/, '') + ')';
    },
    // Pack 01 is the 1st Invoice. A later Pack tab is the next invoice. Membership
    // is the pack the lead sits on, not a date window.
    henningsenInvoiceSummary: function (leads) {
      const groups = new Map();
      for (const l of leads || []) {
        const n = l && l.invoice >= 1 ? l.invoice : this.henningsenPackNumber(l && l.pack);
        if (!(n >= 1)) continue;
        let row = groups.get(n);
        if (!row) {
          row = {
            number: n,
            key: 'inv' + n,
            label: this.henningsenInvoiceLabel(n, l.pack),
            kind: 'pack',
            signedGoal: null,
            pricePerLead: this.henningsen.pricePerLead,
            leads: 0, signed: 0, start: '', end: '',
          };
          groups.set(n, row);
        }
        row.leads++;
        if (l.status === 'Signed') row.signed++;
        const date = l.createdDate || l.date || '';
        if (date && (!row.start || date < row.start)) row.start = date;
        if (date && (!row.end || date > row.end)) row.end = date;
      }
      return [...groups.values()].sort((a, b) => a.number - b.number);
    },
    // Revenue is $412 × billable leads, capped at 50 per pack, in received order.
    // Not qualified still counts as a delivered lead. A date range bills the
    // leads in that range that still sit inside the pack cap.
    henningsenFigures: function (allLeads, range) {
      const cfg = this.henningsen;
      const view = invoiceFromRange(range);
      const all = (allLeads || []).filter((l) => l && l.createdDate).slice().sort(byReceived);
      const packLeads = view ? all.filter((l) => (l.invoice || this.henningsenPackNumber(l.pack)) === view) : all;
      const billedIds = new Set();
      const byPack = new Map();
      for (const l of all) {
        const n = l.invoice || this.henningsenPackNumber(l.pack) || 1;
        if (!byPack.has(n)) byPack.set(n, []);
        byPack.get(n).push(l);
      }
      for (const rows of byPack.values()) {
        rows.slice(0, cfg.packSize).forEach((l) => billedIds.add(l.leadId || (l.createdDate + '|' + l.name)));
      }
      const dateFiltered = view
        ? packLeads.filter((l) => !range || ((!range.start || (l.createdDate || l.date) >= range.start) && (!range.end || (l.createdDate || l.date) <= range.end)) || range.invoice)
        : packLeads.filter((l) => inWindow(l.createdDate || l.date, range));
      const billed = dateFiltered.filter((l) => billedIds.has(l.leadId || (l.createdDate + '|' + l.name)));
      const revenue = billed.length * cfg.pricePerLead;
      const delivered = packLeads.length;
      const remaining = Math.max(0, cfg.packSize - delivered);
      const budgetLeft = Math.max(0, cfg.orderAmount - (packLeads.filter((l) => billedIds.has(l.leadId || (l.createdDate + '|' + l.name))).length * cfg.pricePerLead));
      const shown = view || (this.henningsenInvoiceSummary(all)[0] && this.henningsenInvoiceSummary(all).slice(-1)[0].number) || 1;
      return {
        packSize: cfg.packSize,
        pricePerLead: cfg.pricePerLead,
        orderAmount: cfg.orderAmount,
        paidDate: cfg.paidDate,
        cycleStart: cfg.cycleStart,
        dailyCap: cfg.dailyCap,
        weeklyCap: cfg.weeklyCap,
        delivered,
        deliveredInRange: dateFiltered.length,
        billed: billed.length,
        signed: dateFiltered.filter((l) => l.status === 'Signed').length,
        remaining,
        revenue,
        budgetLeft,
        revenueNote: '$' + cfg.pricePerLead + ' × ' + billed.length + ' billable lead' + (billed.length === 1 ? '' : 's'),
        invoice: shown,
        invoiceLabel: this.henningsenInvoiceLabel(shown, (packLeads[0] && packLeads[0].pack) || ''),
        kind: 'pack',
      };
    },
    henningsenPackLine: function (leads) {
      const figures = this.henningsenFigures(leads, { start: null, end: null });
      const cfg = this.henningsen;
      return {
        key: 'henningsen',
        mode: 'pack',
        label: 'Henningsen Injury Attorneys · GA',
        purchased: cfg.packSize,
        delivered: figures.delivered,
        remaining: figures.remaining,
        over: Math.max(0, figures.delivered - cfg.packSize),
        complete: figures.delivered >= cfg.packSize,
        renewal: figures.remaining <= 14,
        renewalNote: '',
        renewalWhy: figures.remaining <= 0 ? 'Pack complete' : figures.remaining + ' leads remaining',
        pace: cfg.dailyCap + '/day · ' + cfg.weeklyCap + '/week · ' + cfg.packSize + ' per ' + cfg.cycleDays + '-day cycle',
        pricePerLead: cfg.pricePerLead,
        history: cfg.packSize + ' GA leads at $' + cfg.pricePerLead + ' · $' + cfg.orderAmount.toLocaleString('en-US') + ' paid ' + cfg.paidDate + ' · launch ' + cfg.cycleStart,
      };
    },
    // `packs` is [{ n, title, leads }], already without rows that moved to another pack.
    // Pack 1 is the 1st Invoice in full. Pack 2 is locked: every Pack 02 lead plus
    // P03-002. Pack 03 and later overflow tabs feed the open signed-case invoice
    // until it holds 7 signed cases. Leads are ordered by the date they were
    // received, then by pack and pack id.
    ruyInvoicesFromPacks: function (packs) {
      const goal = this.ruy.signedGoal;
      const lockedSecond = new Set((this.ruy.lockedSecondLeadIds || []).map((id) => String(id).toUpperCase()));
      const sorted = (packs || []).slice().sort((a, b) => a.n - b.n || String(a.title || '').localeCompare(String(b.title || '')));
      const invoices = [];
      const secondLeads = [];
      const laterLeads = [];
      for (const pack of sorted) {
        if (!pack || !(pack.n >= 1)) continue;
        const leads = (pack.leads || []).filter((l) => l && !ruyMovedAway(l.note)).slice().sort(byReceived);
        if (pack.n === 1) {
          invoices.push({
            number: 1, kind: 'pack', pack: 1, signedGoal: null, leads: leads.map((l) => Object.assign({}, l, {
              invoice: 1, kind: 'pack', signedGoal: null, pack: 1,
            })),
          });
          continue;
        }
        for (const l of leads) {
          const row = Object.assign({}, l, { pack: pack.n });
          if (pack.n === 2 || lockedSecond.has(String(l.leadId || '').toUpperCase())) secondLeads.push(row);
          else laterLeads.push(row);
        }
      }
      secondLeads.sort(byReceivedThenPack);
      laterLeads.sort(byReceivedThenPack);
      if (secondLeads.length) {
        const signed = secondLeads.filter((l) => l.signed).length;
        invoices.push({
          number: 2, kind: 'signed-cases', pack: 2, signedGoal: goal, open: signed < goal,
          leads: secondLeads.map((l) => Object.assign({}, l, {
            invoice: 2, kind: 'signed-cases', signedGoal: goal, pack: l.pack,
          })),
        });
      }
      return invoices.concat(signedCaseInvoicesFromLeads(laterLeads, goal, 3));
    },
    ruyLockedSpend: function (invoice) {
      const locked = this.ruy.lockedSpend || {};
      const n = Number(invoice);
      return locked[n] != null ? locked[n] : null;
    },
    // Invoice 1 and 2 stay at the approved locked spend. The open later invoice
    // is all-time spend minus those locked packs, so it grows after Dec 28.
    ruyInvoiceSpend: function (invoice, allTimeSpend) {
      const n = Number(invoice);
      const locked = this.ruyLockedSpend(n);
      if (locked != null) return locked;
      if (!(n >= 3) || allTimeSpend == null || !isFinite(allTimeSpend)) return allTimeSpend;
      const first = this.ruyLockedSpend(1) || 0;
      const second = this.ruyLockedSpend(2) || 0;
      return Math.round((allTimeSpend - first - second) * 100) / 100;
    },
    // Flattened tracker rows used to tag CRM leads. Moved-away rows are already gone.
    ruyMembersFromInvoices: function (invoices) {
      const members = [];
      for (const inv of invoices || []) {
        for (const l of inv.leads || []) members.push(l);
      }
      return members;
    },
    // Tag each CRM lead with the tracker row that is actually in a pack.
    // Email, then phone, then name. A higher invoice wins when both the old row
    // and the destination row match, which keeps the moved lead on Pack 02.
    // Tracker "Signed" upgrades a CRM row that has not been marked signed yet.
    ruyApplyInvoices: function (crmLeads, members) {
      const byEmail = new Map();
      const byPhone = new Map();
      const byName = new Map();
      const prefer = (a, b) => (a.invoice || 0) - (b.invoice || 0) || leadSeq(a.leadId) - leadSeq(b.leadId);
      const put = (map, key, member) => {
        if (!key) return;
        const cur = map.get(key);
        if (!cur || prefer(member, cur) > 0) map.set(key, member);
      };
      for (const m of members || []) {
        put(byEmail, normEmail(m.email), m);
        put(byPhone, phone10(m.phone), m);
        put(byName, normName(m.name), m);
      }
      return (crmLeads || []).map((l) => {
        if (!l) return l;
        const hit = byEmail.get(normEmail(l.email)) || byPhone.get(phone10(l.phone)) || byName.get(normName(l.name)) || null;
        if (!hit) return Object.assign({}, l, { invoice: null, leadId: '', pack: null, invoiceKind: null });
        const next = Object.assign({}, l, {
          invoice: hit.invoice, leadId: hit.leadId || '', pack: hit.pack, invoiceKind: hit.kind || null,
        });
        if (hit.signed && next.status !== 'Signed') next.status = 'Signed';
        return next;
      });
    },
    ruyInvoiceSummary: function (leads) {
      const cfg = this.ruy;
      const price = cfg.priorPacks[0] ? cfg.priorPacks[0].price : null;
      const groups = new Map();
      for (const l of leads || []) {
        if (!l || !(l.invoice >= 1)) continue;
        let row = groups.get(l.invoice);
        if (!row) {
          row = {
            number: l.invoice,
            key: 'inv' + l.invoice,
            label: ruyInvoiceLabel(l.invoice),
            kind: l.invoice === 1 ? 'pack' : 'signed-cases',
            signedGoal: l.invoice === 1 ? null : cfg.signedGoal,
            pricePerLead: null,
            leads: 0, signed: 0, start: '', end: '',
          };
          groups.set(l.invoice, row);
        }
        row.leads++;
        if (l.status === 'Signed') row.signed++;
        const date = l.createdDate || l.date || '';
        if (date && (!row.start || date < row.start)) row.start = date;
        if (date && (!row.end || date > row.end)) row.end = date;
      }
      return [...groups.values()].sort((a, b) => a.number - b.number).map((row) => {
        row.open = row.kind === 'signed-cases' && row.signedGoal > 0 && row.signed < row.signedGoal;
        return row;
      });
    },
    // Counts and money for Ruy. `range` filters which leads contribute revenue.
    // The signed-case goal and budget left are the whole cycle, not the range.
    // Cycle leads are never sliced at 50. The order is booked once, on its paid
    // date. A range that has cycle leads but not that date does not invent a
    // per-lead price and does not report revenue as $0.
    // Tagged leads use tracker invoices. Untagged leads keep the Dec 8 cutoff.
    // Money for leads already tagged with tracker invoices. An invoice filter
    // (`range.invoice` or `range.key` of invN) uses membership, not the date
    // span stored beside it. A plain date range still limits which of those
    // members contribute revenue, and it never pulls the other pack's leads in.
    ruyTaggedFigures: function (all, range) {
      const cfg = this.ruy;
      const invoice1Amount = finite(cfg.invoice1Amount) != null ? cfg.invoice1Amount : 0;
      const goal = cfg.signedGoal;
      const view = invoiceFromRange(range);
      const signedOf = (rows) => rows.filter((l) => l.status === 'Signed').length;
      const packLeads = all.filter((l) => l.invoice === 1);
      const signedNumbers = [...new Set(all.filter((l) => l.invoice >= 2).map((l) => l.invoice))].sort((a, b) => a - b);
      const orderInvoice = signedNumbers.indexOf(2) >= 0 ? 2 : (signedNumbers[0] || null);
      const activeNumber = signedNumbers.length ? signedNumbers[signedNumbers.length - 1] : null;
      const activeLeads = activeNumber ? all.filter((l) => l.invoice === activeNumber) : [];
      const cycleRows = view ? all.filter((l) => l.invoice === view) : activeLeads;
      const displayedGoal = view === 1 ? null : goal;
      const cycleSigned = signedOf(cycleRows);
      const dateOf = (l) => l.createdDate || l.date || '';
      const dateFiltered = (rows) => rows.filter((l) => inWindow(dateOf(l), range));
      const cycleInRange = view ? cycleRows : dateFiltered(cycleRows);
      const priorRows = view >= 2 ? [] : packLeads;
      const priorInWindow = view ? priorRows : packLeads.filter((l) => inWindow(dateOf(l), range));
      const priorBilled = priorInWindow.length;
      const priorShares = allocateFixedAmount(packLeads, invoice1Amount);
      const priorRevenue = packLeads.length ? sumShares(priorInWindow, priorShares) : 0;
      const orderLeads = orderInvoice ? all.filter((l) => l.invoice === orderInvoice) : [];
      const includesOrderLeads = view ? view === orderInvoice : dateFiltered(orderLeads).length > 0;
      const paidInRange = view ? view === orderInvoice : inWindow(cfg.paidDate, range);
      const laterInvoice = view >= 2 && view !== orderInvoice;
      const orderIncluded = !!(includesOrderLeads && paidInRange && finite(cfg.orderAmount) != null && !laterInvoice);
      const orderOutsideRange = !!(includesOrderLeads && !paidInRange && !laterInvoice);
      let revenue = priorRevenue + (orderIncluded ? cfg.orderAmount : 0);
      if (laterInvoice) revenue = null;
      else if (orderOutsideRange && priorRevenue === 0) revenue = null;
      const remainingCases = displayedGoal > 0 ? Math.max(0, displayedGoal - cycleSigned) : null;
      const budgetBasis = view || activeNumber;
      const budgetApplies = !!(budgetBasis && budgetBasis === orderInvoice && finite(cfg.orderAmount) != null && goal > 0);
      const budgetSigned = budgetApplies ? signedOf(all.filter((l) => l.invoice === budgetBasis)) : 0;
      const budgetLeft = view === 1 ? 0 : (budgetApplies ? cfg.orderAmount * Math.max(0, goal - budgetSigned) / goal : null);
      const shownInvoice = view || activeNumber;
      const invoiceLabel = shownInvoice ? ruyInvoiceLabel(shownInvoice) : '';
      const showOrderAmount = (view ? view === orderInvoice : activeNumber === orderInvoice) ? cfg.orderAmount : null;
      const parts = [];
      if (priorBilled) parts.push((view === 1 ? '1st Invoice · ' : '1st Invoice ') + '$' + invoice1Amount.toLocaleString('en-US') + ' fixed · ' + priorBilled + ' of ' + packLeads.length + ' leads');
      if (orderIncluded) parts.push('$' + cfg.orderAmount.toLocaleString('en-US') + ' order · ' + goal + ' signed-case goal');
      const revenueNote = laterInvoice
        ? invoiceLabel + ' has no order yet. No per-lead price and no lead cap.'
        : (revenue == null
          ? 'No per-lead price. The $' + cfg.orderAmount.toLocaleString('en-US') + ' order was paid ' + cfg.paidDate + '.'
          : (parts.join(' · ') || 'Signed-case order'));
      const dates = cycleRows.map(dateOf).filter(Boolean).sort();
      return {
        priorLeads: packLeads.length,
        priorBilled,
        priorRevenue,
        cycleLeads: cycleRows.length,
        cycleLeadsInRange: cycleInRange.length,
        cycleSigned,
        cycleSignedInRange: signedOf(cycleInRange),
        signedGoal: displayedGoal,
        remainingCases,
        goalReached: displayedGoal > 0 && cycleSigned >= displayedGoal,
        orderAmount: showOrderAmount,
        paidDate: cfg.paidDate,
        cycleStart: dates[0] || cfg.cycleStart,
        orderIncluded,
        orderOutsideRange,
        revenue,
        budgetLeft,
        revenueNote,
        pricePerLead: null,
        kind: view === 1 ? 'pack' : 'signed-cases',
        invoice: shownInvoice,
        invoiceLabel,
      };
    },
    ruyFigures: function (allLeads, range) {
      const cfg = this.ruy;
      const all = (allLeads || []).filter((l) => l && l.createdDate);
      if (all.some((l) => l.invoice >= 1)) return this.ruyTaggedFigures(all, range);
      const prior = all.filter((l) => l.createdDate < cfg.cycleStart).slice().sort(ruyLeadOrder);
      const cap = cfg.priorPacks.reduce((a, p) => a + p.size, 0);
      const billedPrior = prior.slice(0, cap);
      const invoice1Amount = finite(cfg.invoice1Amount) != null ? cfg.invoice1Amount : 0;
      const priorShares = allocateFixedAmount(billedPrior, invoice1Amount);
      const priorInWindow = billedPrior.filter((l) => inWindow(l.createdDate, range));
      const priorBilled = priorInWindow.length;
      const priorRevenue = billedPrior.length ? sumShares(priorInWindow, priorShares) : 0;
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
      if (priorBilled) parts.push('1st Invoice $' + invoice1Amount.toLocaleString('en-US') + ' fixed · ' + priorBilled + ' of ' + billedPrior.length + ' leads');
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
      const history = figures.invoiceLabel
        ? ('1st Invoice (Pack 01): ' + figures.priorLeads + ' leads, fixed $' + (cfg.invoice1Amount || 0).toLocaleString('en-US') + '. '
          + figures.invoiceLabel + ': ' + figures.cycleLeads + ' leads, no lead cap.')
        : ((figures.priorLeads >= cap ? 'Pack 1 completed at ' + cap + '. ' : '')
          + 'From ' + cfg.cycleStart + ': ' + figures.cycleLeads + ' leads, no lead cap.');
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
    // Pack 01 is the 1st Invoice. Overflow pack tabs stay on the open invoice
    // until it holds 6 signed cases. Unlike Ruy, there is no closed per-lead
    // pack in front of the goal.
    jfineInvoicesFromPacks: function (packs) {
      const goal = this.jfine.signedGoal;
      const sorted = (packs || []).slice().sort((a, b) => a.n - b.n || String(a.title || '').localeCompare(String(b.title || '')));
      const cycleLeads = [];
      for (const pack of sorted) {
        if (!pack || !(pack.n >= 1)) continue;
        const leads = (pack.leads || []).filter((l) => l && !ruyMovedAway(l.note));
        for (const l of leads) cycleLeads.push(Object.assign({}, l, { pack: pack.n }));
      }
      cycleLeads.sort(byReceivedThenPack);
      return signedCaseInvoicesFromLeads(cycleLeads, goal, 1);
    },
    jfineInvoiceSummary: function (leads) {
      const cfg = this.jfine;
      const groups = new Map();
      for (const l of leads || []) {
        if (!l || !(l.invoice >= 1)) continue;
        let row = groups.get(l.invoice);
        if (!row) {
          row = {
            number: l.invoice,
            key: 'inv' + l.invoice,
            label: ruyInvoiceLabel(l.invoice),
            kind: 'signed-cases',
            signedGoal: cfg.signedGoal,
            pricePerLead: null,
            leads: 0, signed: 0, start: '', end: '',
          };
          groups.set(l.invoice, row);
        }
        row.leads++;
        if (l.status === 'Signed') row.signed++;
        const date = l.createdDate || l.date || '';
        if (date && (!row.start || date < row.start)) row.start = date;
        if (date && (!row.end || date > row.end)) row.end = date;
      }
      return [...groups.values()].sort((a, b) => a.number - b.number).map((row) => {
        row.open = row.signedGoal > 0 && row.signed < row.signedGoal;
        return row;
      });
    },
    jfineFigures: function (allLeads, range) {
      const cfg = this.jfine;
      const all = (allLeads || []).filter((l) => l && l.createdDate);
      const goal = cfg.signedGoal;
      const view = invoiceFromRange(range);
      const signedOf = (rows) => rows.filter((l) => l.status === 'Signed').length;
      const dateOf = (l) => l.createdDate || l.date || '';
      const dateFiltered = (rows) => rows.filter((l) => inWindow(dateOf(l), range));
      const invoiceNumbers = [...new Set(all.filter((l) => l.invoice >= 1).map((l) => l.invoice))].sort((a, b) => a - b);
      const orderInvoice = invoiceNumbers.indexOf(1) >= 0 ? 1 : (invoiceNumbers[0] || 1);
      const activeNumber = invoiceNumbers.length ? invoiceNumbers[invoiceNumbers.length - 1] : 1;
      const cycleRows = view ? all.filter((l) => l.invoice === view) : (invoiceNumbers.length ? all.filter((l) => l.invoice === activeNumber) : all);
      const cycleInRange = view ? cycleRows : dateFiltered(cycleRows);
      const cycleSigned = signedOf(cycleRows);
      const remainingCases = goal > 0 ? Math.max(0, goal - cycleSigned) : null;
      const paidInRange = view ? view === orderInvoice : inWindow(cfg.paidDate, range);
      const laterInvoice = view >= 1 && view !== orderInvoice;
      const orderIncluded = !!(!laterInvoice && paidInRange && finite(cfg.orderAmount) != null);
      const cyclePresent = cycleRows.length > 0 || all.length === 0;
      const orderOutsideRange = !!(!laterInvoice && cyclePresent && !paidInRange);
      let revenue = orderIncluded ? cfg.orderAmount : 0;
      if (laterInvoice) revenue = null;
      else if (orderOutsideRange) revenue = null;
      const budgetApplies = !laterInvoice && finite(cfg.orderAmount) != null && goal > 0 && (view ? view === orderInvoice : true);
      const budgetSigned = budgetApplies ? signedOf(all.filter((l) => (l.invoice === orderInvoice) || !(l.invoice >= 1))) : 0;
      const budgetLeft = budgetApplies ? cfg.orderAmount * Math.max(0, goal - budgetSigned) / goal : null;
      const shownInvoice = view || (invoiceNumbers.length ? activeNumber : null);
      const invoiceLabel = shownInvoice ? ruyInvoiceLabel(shownInvoice) : '';
      const showOrderAmount = (!view || view === orderInvoice) ? cfg.orderAmount : null;
      const revenueNote = laterInvoice
        ? invoiceLabel + ' has no order yet. No per-lead price and no lead cap.'
        : (revenue == null
          ? 'No per-lead price. The $' + cfg.orderAmount.toLocaleString('en-US') + ' order was paid ' + cfg.paidDate + '.'
          : ('$' + cfg.orderAmount.toLocaleString('en-US') + ' order · ' + goal + ' signed-case goal'));
      const dates = cycleRows.map(dateOf).filter(Boolean).sort();
      return {
        cycleLeads: cycleRows.length,
        cycleLeadsInRange: cycleInRange.length,
        cycleSigned,
        cycleSignedInRange: signedOf(cycleInRange),
        signedGoal: goal,
        remainingCases,
        goalReached: goal > 0 && cycleSigned >= goal,
        orderAmount: showOrderAmount,
        paidDate: cfg.paidDate,
        cycleStart: dates[0] || cfg.cycleStart,
        orderIncluded,
        orderOutsideRange,
        revenue,
        budgetLeft,
        revenueNote,
        pricePerLead: null,
        kind: 'signed-cases',
        invoice: shownInvoice,
        invoiceLabel,
      };
    },
    jfinePackLine: function (leads) {
      const figures = this.jfineFigures(leads, { start: null, end: null });
      return {
        key: 'jfine',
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
        history: figures.cycleLeads + ' leads, no lead cap. Goal is ' + this.jfine.signedGoal + ' signed cases.',
      };
    },
    // Any client_details row with those three fields blank. `goal` is optional:
    // Ruy has 7, J Fine has 6. Nothing here divides by pack size or price.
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
