(function () {
  const $ = (sel) => document.querySelector(sel);
  const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
  const pct = (n) => (isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 1 }) : '0') + '%';
  const AZ_NEW_BUDGET = 75000;
  const MARKETING_FEE_SHARE = 0.35;
  const AZ_BUDGET_FROM = '2026-09-21';
  // Combined ad-budget pool across all three invoiced tranches, all at the AZ_BUDGET_FROM window's
  // 35% fee rate (open-ended, so a same-rate top-up just adds to the pool rather than needing its
  // own tranche/window): $20,000 (9/9) + $48,750 (9/21, 65% of $75k) + $48,750 (10/21, 65% of a
  // second $75k payment) = $117,500.
  const AD_BUDGET_TOTAL = 117500;
  const AD_BUDGET_FROM = '2026-09-09';
  // Agency (AZ) $75,000 invoices, spent down in order. The list and the close rule live in
  // ClientMath so this page and /overview name the same invoice. Each is $48,750 ad budget and
  // a flat $26,250 marketing fee (35% of the invoice total, never 35% of spend). A day's draw
  // is Arizona's own campaign spend (including the W2 WA campaign's misrouted 11/7–11/12 spend;
  // from WA_OWN_SPEND_FROM that campaign is Washington's) PLUS Sasooness's Lead Prosper /
  // WAGENCY AZ share from partnerDeduction — the same two amounts the Ad Spend tile adds.
  // The day $48,750 is used up, the next invoice starts the following day and the overspend
  // carries in. Invoice #1367 fills Oct 1–Nov 11 ($49,119.75, $369.75 over). Invoice #1381
  // fills Nov 12–Dec 14 (combined $48,955.15 + the $369.75 carry = $49,324.90, $574.90 over).
  // Whop #00000023 starts Dec 15 and stays open, with a 188-lead target.
  const AGENCY_INVOICE_FROM = ClientMath.AGENCY_INVOICE_FROM;
  // Own ads and the Lead Prosper share, one row per amount, through `asOf`.
  function agencyBudgetRows(asOf) {
    const rows = [];
    for (const r of azOwnSpendRows()) {
      if (!r.date || r.date < AGENCY_INVOICE_FROM || (asOf && r.date > asOf)) continue;
      if (!(r.spend > 0)) continue;
      rows.push({ date: r.date, spend: r.spend });
    }
    const leads = state.leads.filter((l) => programOfLead(l) === 'agency' && l.createdDate && l.createdDate >= AGENCY_INVOICE_FROM && (!asOf || l.createdDate <= asOf));
    for (const d of partnerDeduction(leads).days) {
      if (!d.date || !(d.deduct > 0)) continue;
      rows.push({ date: d.date, spend: d.deduct });
    }
    return rows;
  }
  // Every invoice's state as of `asOf` (YYYY-MM-DD). Invoices not started yet are omitted.
  function agencyInvoices(asOf) {
    return ClientMath.agencyInvoices(agencyBudgetRows(asOf), asOf);
  }
  // The invoice being spent down on `asOf` (null before AGENCY_INVOICE_FROM).
  function currentAgencyInvoice(asOf) {
    if (!asOf || asOf < AGENCY_INVOICE_FROM) return null;
    const list = agencyInvoices(asOf);
    return list[list.length - 1] || null;
  }
  function agencyInvoiceRanges() {
    const today = toISO(pacificToday());
    return ClientMath.agencyInvoiceRanges(agencyInvoices(today), today);
  }
  // The Agency (AZ) quick filter, when one is selected. Null on All time and on a custom range.
  function selectedAgencyInvoice() {
    const m = /^azinv(\d+)$/.exec(state.range.key || '');
    if (!m) return null;
    return (agencyInvoiceRanges()[Number(m[1]) - 1] || {}).invoice || null;
  }
  // Agency leads inside one invoice's window. An open invoice runs through today.
  function agencyInvoiceLeadCount(inv) {
    if (!inv) return 0;
    const end = inv.usedUpOn || toISO(pacificToday());
    let n = 0;
    for (const l of state.leads) {
      if (programOfLead(l) !== 'agency' || !l.createdDate) continue;
      if (l.createdDate < inv.from || l.createdDate > end) continue;
      n++;
    }
    return n;
  }
  // The 10/21 top-up is new money — the first $68,750 (9/9 + 9/21 tranches) must be spent down to
  // zero before any of it counts as "left." See fifoRemaining().
  const AD_BUDGET_PREVIOUS = 68750;
  const PPL_PRICE_PER_LEAD = 425;
  // Two invoiced PPL (WA) payments make up one combined pool, both tracked from the same
  // PPL_BUDGET_FROM start since the per-lead rate hasn't changed: $21,250 (9/21, 50 leads x
  // $425/lead) + $20,000 (10/21) = $41,250.
  const PPL_BUDGET = 41250;
  const PPL_BUDGET_FROM = '2026-09-21';
  // The 10/21 top-up is new money - the first $21,250 (9/21 tranche) must be drawn to zero first.
  const PPL_BUDGET_PREVIOUS = 21250;
  // Each invoice bills $21,250 = 50 leads at $425. Invoice 3 also holds the 16
  // replacements invoices 1 and 2 owe, so its capacity is 66. Later invoices are
  // 50 again. Specs live on LoudrPacks.sasoonessWa so /overview uses the same buckets.
  function pplInvoiceSpec(idx) {
    return LoudrPacks.waInvoiceSpec(idx);
  }
  // Out-of-state and invalid-phone leads are replaced, whether or not the status says
  // Rejected (Dec 1 SOP). The rate is owed ÷ the invoice target, never more than 20%.
  // A lead in EXCLUDED_REPLACEMENTS (replacements.js) is not owed, not listed, and not in the rate.
  const REPLACEMENT_CAP = 20;
  function qualifiesForReplacement(l) {
    const reason = reasonOf(l).toLowerCase();
    return { outOfState: reason.includes('out of state'), invalidPhone: reason.includes('valid phone') };
  }
  function replaceFlags(l) {
    const q = qualifiesForReplacement(l);
    const excluded = !!(q.outOfState || q.invalidPhone) && !!SasoonessReplacements.exclusionOf(l);
    return {
      outOfState: q.outOfState && !excluded,
      invalidPhone: q.invalidPhone && !excluded,
      flagged: (q.outOfState || q.invalidPhone) && !excluded,
      excluded,
    };
  }
  function replacementSummary(leads) {
    let outOfState = 0, invalidPhone = 0, flagged = 0;
    const excluded = [];
    for (const l of leads) {
      const f = replaceFlags(l);
      if (f.excluded) {
        const row = SasoonessReplacements.exclusionOf(l);
        excluded.push({
          name: l.name || '', email: l.email || '', createdDate: l.createdDate || '',
          reason: reasonOf(l), note: row ? row.note : '',
        });
        continue;
      }
      if (!f.flagged) continue;
      flagged++;
      if (f.outOfState) outOfState++;
      if (f.invalidPhone) invalidPhone++;
    }
    return { outOfState, invalidPhone, flagged, owed: flagged, excluded };
  }
  // Splits every WA intake lead since PPL_BUDGET_FROM (Lead Prosper WA and OG WA — the same
  // 109 the PPL lead total counts), in received order. Invoices 1 and 2 are 50 leads.
  // Invoice 3 holds leads #101–166 (50 billable + 16 replacements). Invoice 4 starts at
  // lead #167. OG WA leads start 11/13, after the Lead Prosper tab's last row on 11/12, so
  // counting only Lead Prosper WA left invoice 2 stuck at 16/50. The last entry is the
  // invoice being filled as of that date; one that fills exactly stays last until the next
  // lead arrives. With no leads yet, invoice 1 is still returned so the budget tiles have a row.
  function pplInvoices(asOf) {
    const pplLeads = state.leads
      .filter((l) => programOfLead(l) === 'ppl' && l.createdDate >= PPL_BUDGET_FROM && (!asOf || l.createdDate <= asOf))
      .sort((a, b) => (a.createdDate || '').localeCompare(b.createdDate || ''));
    let chunks = LoudrPacks.chunkSasoonessWa(pplLeads);
    if (!chunks.length) {
      const spec = pplInvoiceSpec(0);
      chunks = [{ invoiceNumber: 1, billableTarget: spec.billableTarget, capacity: spec.capacity, leads: [] }];
    }
    return chunks.map((chunk) => {
      const target = chunk.billableTarget;
      const parts = replacementSummary(chunk.leads);
      return {
        invoiceNumber: chunk.invoiceNumber, target, billableTarget: chunk.billableTarget, capacity: chunk.capacity, leads: chunk.leads,
        replaceable: parts.owed, rate: target ? Math.min((parts.owed / target) * 100, REPLACEMENT_CAP) : 0,
        ...parts,
      };
    });
  }
  // Each invoice's date range for the quick filters. A finished invoice runs from its first
  // lead through its last. The one still filling runs from its first lead through today, and
  // that end is recomputed every render (see syncInvoiceOptions) so a lead that arrived
  // after the last visit is included without a stale end date. Ad spend on a day two
  // invoices share is still split by that day's leads — see invoiceLeadsByDate.
  function pplInvoiceRanges() {
    const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    const md = (iso) => Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10));
    let start = PPL_BUDGET_FROM;
    return pplInvoices().filter((inv) => inv.leads.length).map((inv) => {
      // Invoice 3 stays open through lead 66, not the 50th billable lead.
      const filling = inv.leads.length < inv.capacity;
      const firstLead = inv.leads[0].createdDate;
      const lastLead = inv.leads[inv.leads.length - 1].createdDate;
      const end = filling ? toISO(pacificToday()) : lastLead;
      const r = {
        key: 'inv' + inv.invoiceNumber, start: firstLead, end, filling,
        label: ordinal(inv.invoiceNumber) + ' invoice (' + md(firstLead) + ' – ' + md(end) + (filling ? ', filling' : '') + ')',
      };
      // The next invoice starts the day after — or that same day, when leads past this invoice's
      // capacity came in on its last day.
      const next = pplInvoices()[inv.invoiceNumber];
      const dayAfter = toISO(addDays(new Date(lastLead + 'T00:00:00'), 1));
      const nextFirst = next && next.leads.length ? next.leads[0].createdDate : null;
      start = nextFirst && nextFirst < dayAfter ? nextFirst : dayAfter;
      return r;
    });
  }
  // How many of each invoice's leads arrived on each day. Spend is stored per day, with no
  // time of day, so a day that two invoices share is split by that day's lead counts
  // (3 of the 5 leads on 11/25 stay with invoice 2, 2 go to invoice 3). A day with spend
  // and no leads is not billed to an earlier invoice.
  function invoiceLeadsByDate() {
    return LoudrPacks.invoiceLeadCounts(pplInvoices());
  }
  // Spend on a day with no WA lead used to be left out of every invoice. It belongs
  // to whichever invoice is open that day. A day that does have leads is still split
  // by those leads when two invoices share it. Leads past #50 on invoice 3 stay in
  // that invoice until it reaches 66, so W2 WA spend and Walker's campaign share on
  // those days stay with invoice 3. Nothing is given to invoice 4 until lead #167.
  function invoiceSpendShare(date, inv, counts) {
    if (!inv) return 1;
    const ranges = pplInvoiceRanges().map((r) => ({
      invoiceNumber: Number(r.key.slice(3)), start: r.start, end: r.end,
    }));
    return LoudrPacks.invoiceSpendShare(date, inv.invoiceNumber, counts, ranges);
  }
  // Invoice quick filters sit at the top of the dropdown and are rebuilt every render.
  // PPL (WA) uses inv1, inv2, … Agency (AZ) uses azinv1, azinv2, … Only the tab you're on
  // keeps its group, so the two lists never share a value or overwrite each other.
  function upsertInvoiceGroup(attr, show, label, rangesFn, keyRe) {
    const sel = $('#quick-range');
    let group = sel.querySelector('optgroup[' + attr + ']');
    if (!show) {
      if (group) group.remove();
      if (keyRe.test(state.range.key || '')) state.range.key = 'custom';
      return;
    }
    if (!group) {
      group = document.createElement('optgroup');
      group.label = label;
      group.setAttribute(attr.slice(1, -1), '1');
      const anchor = sel.querySelector('option[value="all"]');
      if (anchor && anchor.nextSibling) sel.insertBefore(group, anchor.nextSibling);
      else sel.appendChild(group);
    }
    const ranges = rangesFn();
    group.innerHTML = ranges.map((r) => '<option value="' + r.key + '">' + escapeHtml(r.label) + '</option>').join('');
    // The open invoice's end is today. If that option is already selected, move the
    // applied range with it so a refresh picks up leads that arrived since the last visit.
    const selected = keyRe.exec(state.range.key || '');
    if (selected) {
      const live = ranges[Number(selected[1]) - 1];
      if (live && (state.range.start !== live.start || state.range.end !== live.end)) {
        state.range.start = live.start;
        state.range.end = live.end;
        const startEl = $('#range-start'), endEl = $('#range-end');
        if (startEl) startEl.value = live.start || '';
        if (endEl) endEl.value = live.end || '';
      }
    }
  }
  function syncInvoiceOptions() {
    const program = state.filters.program;
    upsertInvoiceGroup('[data-invoices]', program === 'ppl', 'PPL (WA) invoices', pplInvoiceRanges, /^inv(\d+)$/);
    upsertInvoiceGroup('[data-az-invoices]', program === 'agency', 'Agency (AZ) invoices', agencyInvoiceRanges, /^azinv(\d+)$/);
    const sel = $('#quick-range');
    const opt = sel.querySelector('option[value="' + state.range.key + '"]');
    sel.value = opt ? state.range.key : 'custom';
  }

  // Sasooness is invoiced $21,250 per Washington invoice. Revenue is $425 × billable
  // leads, capped at 50. Replacement leads in invoice 3 (slots 51–66) do not add revenue,
  // so Budget Left is $0 once the 50 billable leads are in. Ad spend still includes every
  // lead through the invoice's capacity.
  const PPL_INVOICE_AMOUNT = 21250;
  function invoiceBudget(inv) {
    const billableTarget = inv.billableTarget != null ? inv.billableTarget : inv.target;
    return LoudrPacks.sasoonessInvoiceBudget(inv.leads.length, billableTarget, PPL_PRICE_PER_LEAD, PPL_INVOICE_AMOUNT);
  }
  // Leads past an invoice's billable target are replacement slots. They stay in the
  // invoice for spend and lead counts, and they are left out of revenue.
  function replacementSlotSet() {
    const slots = new Set();
    for (const inv of pplInvoices()) {
      const billableTarget = inv.billableTarget != null ? inv.billableTarget : inv.target;
      for (let i = billableTarget; i < inv.leads.length; i++) slots.add(inv.leads[i]);
    }
    return slots;
  }
  function billableLeadCount(leads) {
    const slots = replacementSlotSet();
    let n = 0;
    for (const l of leads || []) if (!slots.has(l)) n++;
    return n;
  }
  function pplCurrentInvoice(asOf) {
    // With an invoice quick filter picked, that invoice is the one shown — its last day can also
    // hold the next invoice's first leads (50 fill invoice 1, the rest spill into invoice 2).
    const picked = selectedInvoice();
    if (picked) return picked;
    const invoices = pplInvoices(asOf);
    return invoices[invoices.length - 1];
  }
  // The invoice picked in the quick filter (state.range.key "invN"), or null.
  function selectedInvoice() {
    const m = /^inv(\d+)$/.exec(state.range.key || '');
    return m ? pplInvoices()[Number(m[1]) - 1] || null : null;
  }
  // To Replace and Replacement Rate for a set of leads. A picked invoice uses that row of the
  // Replacements table, so the tiles match the table. Any other range counts the leads in the
  // range: an invoice whose leads all sit inside the range contributes its table owed and its
  // target, and leftover leads contribute their own flags. Excluded leads are already out of
  // those counts. All time used to fall through to the filling invoice, which is why the rate
  // sat at 0% for invoice 3 no matter what was selected.
  function replacementOf(leads, invoice) {
    if (invoice) {
      return {
        wholeInvoice: true, invoiceNumber: invoice.invoiceNumber, owed: invoice.replaceable,
        flagged: invoice.flagged, outOfState: invoice.outOfState, invalidPhone: invoice.invalidPhone,
        excluded: invoice.excluded || [], rate: invoice.rate, target: invoice.target, wholeCount: 1,
      };
    }
    // `inv.target` is the 50 billable leads. Invoice 3's capacity is 66 and must not
    // become this denominator, or the rate would be owed ÷ 66 instead of owed ÷ 50.
    const set = new Set(leads || []);
    let owed = 0, flagged = 0, outOfState = 0, invalidPhone = 0, target = 0, wholeCount = 0;
    let excluded = [];
    const covered = new Set();
    for (const inv of pplInvoices()) {
      if (!inv.leads.length || !inv.leads.every((l) => set.has(l))) continue;
      wholeCount++;
      owed += inv.replaceable;
      flagged += inv.flagged;
      outOfState += inv.outOfState;
      invalidPhone += inv.invalidPhone;
      target += inv.target;
      excluded = excluded.concat(inv.excluded || []);
      for (const l of inv.leads) covered.add(l);
    }
    const partial = [];
    for (const l of set) {
      if (covered.has(l) || programOfLead(l) !== 'ppl') continue;
      partial.push(l);
    }
    // Replacement slots are not billable, so they stay out of this denominator.
    const slots = replacementSlotSet();
    const billablePartial = [];
    for (const l of partial) if (!slots.has(l)) billablePartial.push(l);
    const part = replacementSummary(billablePartial);
    owed += part.flagged;
    flagged += part.flagged;
    outOfState += part.outOfState;
    invalidPhone += part.invalidPhone;
    target += billablePartial.length;
    excluded = excluded.concat(part.excluded || []);
    const rate = target > 0 ? Math.min((owed / target) * 100, REPLACEMENT_CAP) : 0;
    return {
      wholeInvoice: false, invoiceNumber: null, owed, flagged, outOfState, invalidPhone,
      excluded, rate, target, wholeCount,
    };
  }
  function toReplaceDisplay(rep) {
    const breakdown = rep.outOfState + ' out of state · ' + rep.invalidPhone + ' invalid phone';
    const excluded = rep.excluded || [];
    const title = excluded.length
      ? 'Excluded: ' + excluded.map((e) => e.name + ' (' + e.createdDate + ', ' + e.reason + '). ' + e.note).join(' ')
      : 'Show these leads';
    return { value: rep.owed.toLocaleString('en-US'), sub: breakdown, title };
  }
  function replacementRateNote(rep) {
    if (rep.wholeInvoice) return rep.owed + ' to replace on invoice ' + rep.invoiceNumber + ', capped at ' + REPLACEMENT_CAP + '%';
    const where = rep.wholeCount
      ? ' across ' + rep.wholeCount + ' invoice' + (rep.wholeCount === 1 ? '' : 's')
      : ' in this range';
    return rep.owed + ' to replace' + where + ', capped at ' + REPLACEMENT_CAP + '%';
  }
  function replaceSubHtml(rep) {
    const link = (key, text) => '<button type="button" class="kpi-sub-link' + (state.filters.replaceReason === key ? ' is-active' : '') + '" data-replace-part="' + key + '">' + text + '</button>';
    return link('out', rep.outOfState + ' out of state') + ' · ' + link('phone', rep.invalidPhone + ' invalid phone');
  }
  function scrollToLeads() {
    const panel = $('#lead-details-panel');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // Splits a combined budget pool into what's left of the earlier tranche(s) vs. the later
  // top-up, assuming spend draws down the earlier money first (FIFO) — so the newer tranche only
  // starts showing a drawdown once the older one hits zero.
  function fifoRemaining(previousPool, totalPool, spent) {
    const previousLeft = Math.max(0, previousPool - spent);
    const totalLeft = Math.max(0, totalPool - spent);
    return { previousLeft, newLeft: totalLeft - previousLeft };
  }
  const COLOR_GOOGLE = '#3987e5';
  const COLOR_META = '#d95926';
  const COLOR_LEADS = '#3987e5';
  const COLOR_CASES = '#199e70';
  const STATUS_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181'];
  // Two buckets, not three: Agency is AZ (the Main Landing Page's own campaigns plus Lead Prosper
  // leads from the Walker Agency AZ campaign, combined) and PPL is Washington. Who counts as PPL
  // lives in program.js. The lead count is the WA intake channel only. Signed cases also
  // include an LS045 case in Washington that missed those tabs. Agency carries both kinds of
  // spend at once — its own Google/Meta campaigns (attributed by l.campaign, so only the
  // Main-Landing-Page leads pick it up) and the Walker partner deduction (attributed by
  // l.origin, so only the Lead Prosper AZ leads pick it up).
  // PPL never has its own campaign spend, only the Walker deduction.
  const PROGRAMS = [
    { key: 'agency', label: 'Agency (AZ)', short: 'Agency' },
    { key: 'ppl', label: 'PPL (WA)', short: 'PPL' },
  ];
  // sasooness-public/program.js. Leads: WA intake channel only. Signed: that channel, or
  // LS045 when the case is in Washington. Needs marketingSource, state, and caseLocation
  // on each lead from /sasooness-api/data.
  const programOfLead = SasoonessProgram.programOfLead;
  const programOfSigned = SasoonessProgram.programOfSigned;
  // Only Lead Prosper WA leads are bought per lead ($425 each, counted toward invoices).
  const isLpWa = (l) => l.channel === 'Lead Prosper WA';
  // Our own Google campaign for Washington ("W2 WA - Sasooness - 11 07 26"). A landing-page misroute
  // sent ALL its leads to Arizona 11/7-11/12, so that $3,998.36 ($3,329.21 for 11/7-11/11 + $669.15
  // on 11/12) is Arizona ad spend and never Washington's. Earlier note: a media-buying mistake
  // sent its leads to Arizona until 11/13, so its spend before then stays in the Agency (AZ) budget;
  // from 11/13 on its leads land on the OG WA tab and its spend is WA's, out of the PPL budget.
  const WA_OWN_SPEND_FROM = '2026-11-13';
  const isWaOwnSpend = (r) => /\bWA\b/.test(r.campaign || '') && r.date >= WA_OWN_SPEND_FROM;
  const azOwnSpendRows = () => state.campaignSpend.filter((r) => !isWaOwnSpend(r));
  // WA's own-ad spend per day between from and to, with that day's OG WA leads and cost per lead.
  function waOwnDays(from, to) {
    const byDate = new Map();
    for (const r of state.campaignSpend) {
      if (!isWaOwnSpend(r) || (from && r.date < from) || (to && r.date > to)) continue;
      const cur = byDate.get(r.date) || { date: r.date, name: r.campaign, spend: 0, leads: 0 };
      cur.spend += r.spend;
      byDate.set(r.date, cur);
    }
    for (const l of state.leads) {
      if (l.channel !== 'OG WA' || ClientMath.isWagencySource(l)) continue;
      if (!l.createdDate || (from && l.createdDate < from) || (to && l.createdDate > to)) continue;
      const cur = byDate.get(l.createdDate) || { date: l.createdDate, name: l.campaign || 'OG WA', spend: 0, leads: 0 };
      cur.leads++;
      byDate.set(l.createdDate, cur);
    }
    const days = [...byDate.values()].map((d) => ({ ...d, cpl: d.leads > 0 ? d.spend / d.leads : 0 })).sort((a, b) => b.date.localeCompare(a.date));
    return { days, total: days.reduce((t, d) => t + d.spend, 0) };
  }
  const programLabel = (key) => (PROGRAMS.find((p) => p.key === key) || PROGRAMS[0]).label;

  // Special filter values: leads that count as signed cases, statuses folded into the donut's
  // "Other" slice, and leads/spend with no campaign tag.
  const SIGNED = '@signed';
  const OTHER_STATUSES = '@other';
  const NO_CAMPAIGN = '@none';

  const state = {
    leads: [], campaignSpend: [], schedule: [], walker: { campaigns: [], spendDaily: [], leadsDaily: [] }, wagencyDaily: [], warnings: [], trackerStatus: [],
    search: '',
    range: { key: 'all', start: null, end: null },
    // Clicking any figure, row, slice, bar or point on the page sets one of these; every table,
    // tile and chart then re-computes from the leads and spend that match.
    billing: null,
    filters: { status: null, campaign: null, program: 'agency', platform: null, reason: null, replaceReason: null },
    deductCampaign: '',
    topStatuses: [],
    // KPI tile ordering: me is who's logged in (only 'Mark' gets the drag UI); layout holds the
    // saved order per program, fetched once and applied to every render until changed and saved.
    me: null,
    layout: { agency: null, ppl: null },
    editingLayout: false,
    editProgram: null,
    dragTileLayout: null, // working copy of { order, hidden, titles } for tiles, while editingLayout is true
    // Whole-panel customization: order/visibility/renamed title+subtitle, saved as one object
    // under board 'sasooness', program 'panels' (reusing the same /api/layout endpoint).
    panelLayout: null, // { order: [id,...], hidden: {id:true}, titles: {id:{title,sub}} }
    editingPanels: false,
    dragPanelLayout: null, // working copy of the object above, while editingPanels is true
  };

  // One entry per customizable block. `el` is the whole block to drag/hide; `title`/`sub` are the
  // one heading + one subtitle inside it that can be renamed (the two-chart "trends" row only
  // exposes its first chart's heading — renaming the second independently isn't supported).
  const PANEL_BLOCKS = [
    { id: 'daily-leads', el: '#daily-leads-panel', title: '.panel-title', sub: '.panel-sub' },
    { id: 'deduct', el: '#deduct-panel', title: '.panel-title', sub: '.panel-sub' },
    { id: 'origin', el: '#origin-panel', title: '.panel-title', sub: '#origin-sub' },
    { id: 'spend', el: '#spend-panel', title: '.panel-title' },
    { id: 'trends', el: '#trends-panel', title: '.panel-title' },
    { id: 'campaign', el: '#campaign-panel', title: '.panel-title', sub: '#campaign-sub' },
    { id: 'program-summary', el: '#program-summary-panel', title: '.panel-title' },
    { id: 'status-summary', el: '#status-summary-panel', title: '.panel-title' },
    { id: 'period-comparison', el: '#period-comparison-panel', title: '.panel-title' },
    { id: 'lead-details', el: '#lead-details-panel', title: '.panel-title' },
    { id: 'reasons', el: '#reasons-panel', title: '.panel-title', sub: '#reasons-sub' },
    { id: 'invoices', el: '#invoices-panel', title: '.panel-title', sub: '#invoices-sub' },
  ];

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // ---- date range (same math as the main creative dashboard, so "August 2026" etc. line up) ----
  function pad(n) { return String(n).padStart(2, '0'); }
  function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function addDays(d, n) { const nd = new Date(d); nd.setDate(nd.getDate() + n); return nd; }
  function startOfMonth(y, m) { return new Date(y, m - 1, 1); }
  function endOfMonth(y, m) { return new Date(y, m, 0); }
  function mondayOf(d) { const day = d.getDay(); const diff = day === 0 ? -6 : 1 - day; return addDays(d, diff); }
  function pacificToday() {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    return new Date(get('year'), get('month') - 1, get('day'));
  }
  function computeRange(key) {
    const today = pacificToday();
    switch (key) {
      case 'today': return { start: toISO(today), end: toISO(today) };
      case 'yesterday': { const y = addDays(today, -1); return { start: toISO(y), end: toISO(y) }; }
      case 'wtd': return { start: toISO(mondayOf(today)), end: toISO(today) };
      case 'lastweek': { const lastMon = addDays(mondayOf(today), -7); const lastSun = addDays(lastMon, 6); return { start: toISO(lastMon), end: toISO(lastSun) }; }
      case 'all': return { start: null, end: null };
      default: {
        const az = /^azinv(\d+)$/.exec(key);
        if (az) { const r = agencyInvoiceRanges()[Number(az[1]) - 1]; return r ? { start: r.start, end: r.end } : { start: null, end: null }; }
        const inv = /^inv(\d+)$/.exec(key);
        if (inv) { const r = pplInvoiceRanges()[Number(inv[1]) - 1]; return r ? { start: r.start, end: r.end } : { start: null, end: null }; }
        const m = /^(\d{4})-(\d{2})$/.exec(key);
        if (m) { const y = Number(m[1]), mo = Number(m[2]); return { start: toISO(startOfMonth(y, mo)), end: toISO(endOfMonth(y, mo)) }; }
        return { start: null, end: null };
      }
    }
  }

  // Builds the quick-range dropdown fresh off today's date every load, so it never goes stale —
  // Today/Yesterday/This week/Last week/This month/Last month, then every earlier month back to
  // floorYear-floorMonth, newest first. Month keys are "YYYY-MM", which computeRange's default
  // case already parses generically.
  function buildQuickRangeOptions(floorYear, floorMonth) {
    const sel = $('#quick-range');
    const today = pacificToday();
    const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const idxToKey = (idx) => { const y = Math.floor((idx - 1) / 12); return y + '-' + pad(idx - y * 12); };
    const idxToName = (idx) => { const y = Math.floor((idx - 1) / 12); return names[idx - y * 12 - 1] + ' ' + y; };
    const thisIdx = today.getFullYear() * 12 + (today.getMonth() + 1);
    const lastIdx = thisIdx - 1;
    const floorIdx = floorYear * 12 + floorMonth;
    const mkOpt = (value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; return o; };
    sel.innerHTML = '';
    sel.appendChild(mkOpt('all', 'All time'));
    sel.appendChild(mkOpt('today', 'Today'));
    sel.appendChild(mkOpt('yesterday', 'Yesterday'));
    sel.appendChild(mkOpt('wtd', 'This week'));
    sel.appendChild(mkOpt('lastweek', 'Last week'));
    sel.appendChild(mkOpt(idxToKey(thisIdx), 'This month'));
    sel.appendChild(mkOpt(idxToKey(lastIdx), 'Last month'));
    for (let idx = lastIdx - 1; idx >= floorIdx; idx--) sel.appendChild(mkOpt(idxToKey(idx), idxToName(idx)));
    return idxToKey(thisIdx);
  }

  function inRange(dateStr) {
    const { start, end } = state.range;
    if (!dateStr) return !start && !end;
    if (start && dateStr < start) return false;
    if (end && dateStr > end) return false;
    return true;
  }
  function rangeLabel() {
    const { key, start, end } = state.range;
    const opt = document.querySelector(`#quick-range option[value="${key}"]`);
    if (key !== 'custom' && opt) return key === 'all' ? '' : '· ' + opt.textContent.toLowerCase();
    if (start && end) return '· ' + (start === end ? start : start + ' to ' + end);
    return '';
  }
  function rangeText() {
    const { key, start, end } = state.range;
    const opt = document.querySelector(`#quick-range option[value="${key}"]`);
    if (key !== 'custom' && opt) return opt.textContent;
    return start === end ? start : start + ' to ' + end;
  }
  // Sets the date range and keeps the quick-range dropdown and date boxes in step with it.
  function setRange(key, start, end) {
    state.range = { key, start, end };
    const opt = document.querySelector(`#quick-range option[value="${key}"]`);
    $('#quick-range').value = opt ? key : 'custom';
    $('#range-start').value = start || '';
    $('#range-end').value = end || '';
  }

  async function fetchData() {
    try {
      const r = await fetch('/sasooness-api/data', { cache: 'no-store' });
      if (!r.ok) throw new Error('bad status');
      const d = await r.json();
      state.leads = d.leads || [];
      state.campaignSpend = d.campaignSpend || [];
      state.schedule = (d.settings && d.settings.schedule) || [];
      state.walker = d.walker || state.walker;
      state.wagencyDaily = d.wagencyDaily || [];
      state.warnings = (d.settings && d.settings.warnings) || [];
      state.trackerStatus = (d.settings && d.settings.trackerStatus) || [];
      state.billing = d.billing || null;
      if (window.LoudrDetails) LoudrDetails.render(d.details);
      setLive(true);
    } catch (err) {
      setLive(false);
    }
    render();
  }

  function setLive(ok) {
    $('#live-text').textContent = ok ? 'Live – checked just now' : 'Connection lost – retrying…';
    $('#live-pill').style.opacity = ok ? '1' : '.6';
  }

  function statusClass(status) {
    const s = (status || '').toLowerCase();
    if (s.includes('sign') || s === 'client') return 'status-pill--signed';
    if (s.includes('reject')) return 'status-pill--rejected';
    return 'status-pill--other';
  }
  // Matches a raw status VALUE (used for the donut/legend, which groups strictly by the literal
  // CRM status text) — not "is this lead a signed case" (see isSignedCase below for that).
  // Only Lead Tracker's "Signed Up" — the intake tabs' "Client" no longer counts as signed.
  function isSignedStatus(status) { return (status || '').trim() === 'Signed Up'; }
  // A signed case is whatever has a Signed Up Date filled in — Status alone misses real signed
  // leads that come back as "Referred" with SubStatus "Signed Up" (confirmed against the live
  // Lead Tracker sheet, 2026-11-11: several WA rows are Status=Referred/SubStatus=Signed Up with
  // a real Signed Up Date, which the old Status==="Signed Up" check silently dropped).
  function isSignedCase(l) { return !!(l.signedUpDate && String(l.signedUpDate).trim()); }
  // Referrals are signed cases marked referral, plus the three November cases Mark
  // counts on the AZ report. Cost per case uses Signed only, not these.
  const KNOWN_REFERRALS = ['melissa klein', 'cynthia house', 'edel ruiz'];
  function isReferral(l) {
    if (/\breferr/i.test(l.status || '') || /\breferr/i.test(l.subStatus || '')) return true;
    const name = String(l.name || '').toLowerCase().replace(/\s+/g, ' ');
    return KNOWN_REFERRALS.some((n) => name.includes(n));
  }
  // The CRM's raw status column has a dozen+ values (Referred, Lost, Hold, Chase, AZ Chase,
  // Existing Client, blank, ...) that don't matter day to day — collapsed to the three that do.
  function statusBucket(l) {
    if (isSignedCase(l)) return 'Signed';
    if ((l.status || '').toLowerCase().includes('reject')) return 'Rejected';
    return 'Reviewing';
  }

  function matchesSearch(lead) {
    const q = state.search.trim().toLowerCase();
    if (!q) return true;
    return [lead.name, lead.email, lead.phone].some((v) => (v || '').toLowerCase().includes(q));
  }

  // ---- what matches the current filters ----
  // A view that offers its own dimension as the thing to click (the donut for status, the
  // campaign table for campaign, ...) is computed with that one filter skipped, so the other
  // choices stay on screen to switch to instead of vanishing when one is picked.
  const campaignPlatform = () => new Map(state.campaignSpend.map((r) => [r.campaign, r.platform]));

  function leadsFor(skip, ignoreDate, basis) {
    const f = state.filters;
    const platformOf = f.platform && skip !== 'platform' ? campaignPlatform() : null;
    // Every invoice filter, including the one still filling, is that invoice's own
    // leads. A date window through today also pulled in the previous invoice's leads
    // on the shared first day (2 of the Nov 25 leads belong to invoice 2).
    const inv = !ignoreDate ? selectedInvoice() : null;
    const invLeads = inv ? new Set(inv.leads) : null;
    // With the Signed filter on, the date range picks leads by Signed Up Date (same as the Signed
    // Cases tile), so every case signed in the range is listed even if it came in earlier.
    const signedView = f.status && skip !== 'status' && (f.status === SIGNED || f.status === 'Signed');
    // Lead totals follow the intake channel. Signed totals follow programOfSigned, including
    // when the Signed filter is on so those cases show in the table. basis 'lead' keeps the
    // lead series on the channel even while that filter is active.
    const programFn = (basis === 'signed' || (basis !== 'lead' && signedView)) ? programOfSigned : programOfLead;
    return state.leads.filter((l) => {
      if (signedView) { if (!ignoreDate && !inRange(l.signedUpDate)) return false; }
      else if (invLeads && programOfLead(l) === 'ppl' && l.createdDate >= PPL_BUDGET_FROM) { if (!invLeads.has(l)) return false; }
      else if (!ignoreDate && !inRange(l.createdDate)) return false;
      if (f.status && skip !== 'status' && skip !== 'summary') {
        if (f.status === SIGNED || f.status === 'Signed') { if (!isSignedCase(l)) return false; }
        else if (f.status === 'Rejected' || f.status === 'Reviewing') { if (statusBucket(l) !== f.status) return false; }
        else if (f.status === OTHER_STATUSES) { if (state.topStatuses.includes(l.status || '(blank)')) return false; }
        else if ((l.status || '(blank)') !== f.status) return false;
      }
      if (f.campaign && skip !== 'campaign' && (l.campaign || NO_CAMPAIGN) !== f.campaign) return false;
      if (f.program && skip !== 'program' && programFn(l) !== f.program) return false;
      if (f.reason && skip !== 'reason' && reasonOf(l) !== f.reason) return false;
      if (f.replaceReason === 'all' && skip !== 'replace' && skip !== 'summary' && !replaceFlags(l).flagged) return false;
      if (f.replaceReason === 'out' && skip !== 'replace' && skip !== 'summary' && !replaceFlags(l).outOfState) return false;
      if (f.replaceReason === 'phone' && skip !== 'replace' && skip !== 'summary' && !replaceFlags(l).invalidPhone) return false;
      if (platformOf && platformOf.get(l.campaign) !== f.platform) return false;
      return true;
    });
  }

  function spendFor(skip) {
    const f = state.filters;
    // Our own ad spend splits by program: the W2 WA campaign from 11/13 on is PPL (WA); everything
    // else is Agency (AZ). An invoice filter does not take the whole inclusive date range:
    // invoice 2 and invoice 3 both contain 11/25, and that day's spend is split by how many
    // of the day's leads each invoice holds. Walker's deduction is already per lead, so it
    // does not need the same split.
    const ppl = f.program === 'ppl' && skip !== 'program';
    const inv = ppl ? selectedInvoice() : null;
    const counts = inv ? invoiceLeadsByDate() : null;
    const shareOf = (date) => invoiceSpendShare(date, inv, counts);
    return state.campaignSpend.filter((r) => {
      if (isWaOwnSpend(r) !== ppl) return false;
      if (f.campaign && skip !== 'campaign' && r.campaign !== f.campaign) return false;
      if (f.platform && skip !== 'platform' && r.platform !== f.platform) return false;
      if (inv && isWaOwnSpend(r)) return shareOf(r.date) > 0;
      return inRange(r.date);
    }).map((r) => {
      if (!inv || !isWaOwnSpend(r)) return r;
      const share = shareOf(r.date);
      return share === 1 ? r : { ...r, spend: r.spend * share };
    });
  }

  function statusGroups(leads) {
    const groups = new Map();
    for (const l of leads) {
      const key = l.status || '(blank)';
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    return [...groups.entries()].sort((a, b) => b[1] - a[1]);
  }

  // The program tabs are the view you're in, not a filter, so clearing filters keeps the program.
  function resetFilters() {
    state.filters = { status: null, campaign: null, program: state.filters.program, platform: null, reason: null, replaceReason: null };
  }

  function toggleFilter(name, value) {
    state.filters[name] = state.filters[name] === value ? null : value;
    render();
  }

  // ================= active-filter bar =================
  function filterLabel(name, value) {
    if (name === 'status') return 'Status: ' + (value === SIGNED ? 'Signed cases' : value === OTHER_STATUSES ? 'Other statuses' : value);
    if (name === 'campaign') return 'Campaign: ' + (value === NO_CAMPAIGN ? 'No campaign tag' : value);
    if (name === 'program') return 'Program: ' + programLabel(value);
    if (name === 'reason') return 'Rejected: ' + value;
    if (name === 'replaceReason') return value === 'all' ? 'To replace' : value === 'out' ? 'Out of state' : value === 'phone' ? 'Invalid phone' : value;
    return 'Platform: ' + value;
  }
  function renderFilterBar() {
    const chips = Object.entries(state.filters).filter(([name, v]) => v && name !== 'program').map(([name, v]) =>
      '<button class="filter-chip" data-clear="' + name + '" title="Remove this filter">' + escapeHtml(filterLabel(name, v)) + '<span aria-hidden="true">&times;</span></button>'
    );
    if (state.range.key !== 'all') {
      chips.push('<button class="filter-chip" data-clear="range" title="Remove this filter">Dates ' + escapeHtml(rangeLabel().replace('· ', '')) + '<span aria-hidden="true">&times;</span></button>');
    }
    const bar = $('#filter-bar');
    bar.hidden = chips.length === 0;
    bar.innerHTML = chips.length
      ? '<span class="filter-bar-label">Filtered by</span>' + chips.join('') + '<button class="filter-clear-all" data-clear="all">Clear all</button>'
      : '';
  }
  function clearRange() { setRange('all', null, null); }

  // ================= KPI row =================
  // What Sasooness's Agency/PPL leads cost in Walker's campaigns, day by day. A lead's cost lands on
  // the day it reached Sasooness: that day's campaign spend divided by every lead Walker logged
  // from the campaign that day, whatever its status. Summing the sent leads' daily costs gives the
  // ad spend already used on Sasooness's leads.
  // Same function the Overview uses. Charged on the lead's created date, and a day with no
  // Walker lead total is not charged (a lead is not given the whole day's spend).
  function partnerDeduction(leads) {
    return ClientMath.sharedCampaignSpend(leads, state.walker, { floorAtSent: false, dateOf: function (l) { return l.createdDate; } });
  }
  // One breakdown for the Ad Spent tile and the Day by day table. Walker rows are
  // that day's campaign spend × leads sent ÷ the campaign's own leads, except Walker
  // Agency WA from WALKER_WA_FULL_FROM: that campaign is 100% Sasooness-budgeted, so the
  // whole day counts. W2 WA is Sasooness's own campaign, so its whole day counts too.
  // A day two invoices share is split by how many of the day's leads each invoice holds.
  function adSpendBreakdown(leads) {
    const walker = partnerDeduction(leads);
    const ppl = state.filters.program === 'ppl';
    const inv = ppl ? selectedInvoice() : null;
    const counts = inv ? invoiceLeadsByDate() : null;
    const shareOf = (date) => invoiceSpendShare(date, inv, counts);
    const ownDays = ppl ? waOwnDays(state.range.start, state.range.end).days : [];
    const invLeadSet = inv ? new Set(inv.leads) : null;
    const w2Sent = (date) => {
      if (!invLeadSet) return null;
      let n = 0;
      for (const l of state.leads) {
        if (!invLeadSet.has(l) || l.channel !== 'OG WA' || ClientMath.isWagencySource(l)) continue;
        if (l.createdDate === date) n++;
      }
      return n;
    };
    const ownRows = [];
    for (const d of ownDays) {
      const share = shareOf(d.date);
      if (inv && !(share > 0)) continue;
      const sent = inv ? w2Sent(d.date) : d.leads;
      ownRows.push({
        date: d.date, campaign: d.name || 'W2 WA', spend: d.spend,
        walkerLeads: d.leads, n: sent, cpl: d.leads > 0 ? d.spend / d.leads : 0, deduct: d.spend * share,
      });
    }
    // Before Dec 3 the Walker WA campaign stays A÷B×C. From that day the share rows
    // come out and the whole day's spend goes in, still split when two invoices share it.
    // Lead columns are generated vs sent, not the invoice's whole lead list.
    const keptWalker = ppl ? ClientMath.dropWalkerWaFullDays(walker) : walker;
    const wagencyByDate = new Map((state.wagencyDaily || []).map((d) => [d.date, d]));
    const fullWalker = ppl ? ClientMath.walkerWaFullSpend(state.walker, {
      from: state.range.start, to: state.range.end, shareOf,
      counts: (date) => wagencyByDate.get(date) || { generated: 0, sent: 0 },
    }) : { days: [], total: 0 };
    const rows = [
      ...keptWalker.days.map((d) => ({ ...d, campaign: d.name || d.campaignId || 'Walker' })),
      ...fullWalker.days,
      ...ownRows,
    ].sort((a, b) => b.date.localeCompare(a.date) || String(a.campaign).localeCompare(String(b.campaign)));
    const ownTotal = ownRows.reduce((a, d) => a + d.deduct, 0);
    const byCampaign = new Map();
    for (const row of rows) {
      const cur = byCampaign.get(row.campaign) || { campaign: row.campaign, spend: 0, sent: 0, deduct: 0 };
      cur.spend += row.spend; cur.sent += row.n || 0; cur.deduct += row.deduct;
      byCampaign.set(row.campaign, cur);
    }
    return {
      rows,
      campaigns: [...byCampaign.values()].sort((a, b) => b.deduct - a.deduct),
      total: keptWalker.total + fullWalker.total + ownTotal,
    };
  }

  // The contract's ad budget and marketing fee are monthly amounts from the Sasooness tab, one
  // row per month normally — but a month can have a second row for a mid-month rate change (e.g.
  // a budget bump effective the 21st), sorted by (month, day) from the server. Every day prorates
  // by its own calendar month's day count, so a full month still totals to exactly its row's
  // figure when there's one row, and blends two rows' daily shares when there are two. With no
  // dates chosen the full schedule counts (through the end of its last month, whole, as the sheet
  // totals it); with a range, each day carries its own share. A month past the end of the
  // schedule repeats its last row.
  //
  // September itself is handled differently: it's not a calendar month with a flat monthly rate
  // like Jan-Aug, it's two invoiced tranches whose fee scales with actual ad spend at each
  // tranche's own rate (37.5% for 9/9-9/20, 35% for 9/21 onward) — see renderKpis. So the
  // schedule's own Sep rows are excluded from this day-by-day proration, capped at end of August.
  function contractForRange(rangeOverride) {
    const sched = state.schedule;
    if (!sched.length) return { budget: 0, fee: 0 };
    const { start, end } = rangeOverride || state.range;
    const first = sched[0].month;
    const lastEntry = sched[sched.length - 1];
    const noFilter = !start && !end;
    const from = start || first + '-01';
    // True "all time" counts the whole last scheduled month even if it isn't over yet (the
    // contract's full planned total); an open-ended range instead stops at today.
    const to = end || (noFilter ? toISO(endOfMonth(Number(lastEntry.month.slice(0, 4)), Number(lastEntry.month.slice(5, 7)))) : toISO(pacificToday()));
    let budget = 0, fee = 0;
    for (let d = new Date(from + 'T00:00:00'), stop = new Date(to + 'T00:00:00'); d <= stop; d.setDate(d.getDate() + 1)) {
      const key = d.getFullYear() + '-' + pad(d.getMonth() + 1);
      if (key < first || key >= '2026-09') continue;
      let row = null;
      for (const r of sched) {
        if (r.month > key || (r.month === key && r.day > d.getDate())) break;
        row = r;
      }
      if (!row) continue;
      const days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      budget += row.budget / days;
      fee += row.fee / days;
    }
    return { budget, fee };
  }

  function renderKpis(leads, spendRows) {
    const total = leads.length;
    // Signed counts by SIGNED UP DATE, not Created Date — a lead created outside the picked range
    // can still have signed inside it (and vice versa), so this is a separately date-filtered set
    // from `leads` above (which stays Created-Date-based for everything else: Total Leads,
    // Rejected, spend/budget windows).
    const signedRows = leadsFor(undefined, true, 'signed').filter((l) => isSignedCase(l) && inRange(l.signedUpDate));
    const referralCount = signedRows.filter(isReferral).length;
    const signed = signedRows.length - referralCount;
    const rejected = leads.filter((l) => statusClass(l.status) === 'status-pill--rejected').length;
    const conversionRate = total > 0 ? (signed / total) * 100 : 0;
    const program = state.filters.program;
    let tiles;
    let replaceView = null;

    if (program === 'ppl') {
      // WA leads don't come from our own ad account, but Walker's shared campaign deduction
      // (same day-by-day method as Bryan/PPL) still applies, so spend and CPL are real numbers.
      // Budget Left stays on the invoice the range ends in. To Replace and Replacement Rate
      // follow the selected invoice, or the leads in the range when no invoice is picked.
      const pplInvoice = pplCurrentInvoice(state.range.end);
      replaceView = replacementOf(leads, selectedInvoice());
      const rep = replaceView;
      const toReplace = toReplaceDisplay(rep);
      // Two kinds of WA lead: Lead Prosper WA and OG WA (our own W2 WA Google campaign).
      // Both count as leads. Revenue below is $425 per billable lead, not per replacement.
      const lpCount = leads.filter(isLpWa).length;
      const ogCount = total - lpCount;
      const adParts = adSpendBreakdown(leads);
      const waOwn = adParts.campaigns.filter((c) => /\bWA\b/.test(c.campaign) && !/agency/i.test(c.campaign)).reduce((a, c) => a + c.deduct, 0);
      const walkerSpent = adParts.total - waOwn;
      const adSpent = adParts.total;
      const cpl = total > 0 && adSpent > 0 ? adSpent / total : 0;
      // Revenue is $425 × billable leads. Invoice 3's replacement slots stay in the
      // lead count and in ad spend (Profit, Margin, CPL, Cost/Case, Client CPC) and
      // do not add revenue. Budget Left uses the same cap, per invoice.
      const billable = billableLeadCount(leads);
      const revenue = PPL_PRICE_PER_LEAD * billable;
      const invBudget = invoiceBudget(pplInvoice);
      const budgetLeft = invBudget.left;
      const billableWord = pplInvoice.capacity > pplInvoice.billableTarget ? ' billable' : '';
      const pplBudgetNote = money(PPL_INVOICE_AMOUNT) + ' invoice ' + pplInvoice.invoiceNumber + ' − ' + money(invBudget.revenue) + ' revenue (' + invBudget.leads + billableWord + ' leads)';
      const revenueNote = billable === total
        ? '$' + PPL_PRICE_PER_LEAD + ' × ' + total.toLocaleString('en-US') + ' leads'
        : '$' + PPL_PRICE_PER_LEAD + ' × ' + billable.toLocaleString('en-US') + ' billable leads · ' + (total - billable).toLocaleString('en-US') + ' replacements not billed';
      const costPerCase = signed > 0 && adSpent > 0 ? adSpent / signed : 0;
      const cpcWithFee = signed > 0 ? revenue / signed : 0;
      const profit = revenue - adSpent;
      const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
      const dash = '—';
      tiles = [
        ['leads', 'Total Leads', total.toLocaleString('en-US'), ogCount ? lpCount + ' Lead Prosper + ' + ogCount + ' OG WA' : programLabel(program) + ' program', 'Click to clear the filters'],
        ['signed', 'Signed', signed.toLocaleString('en-US'), 'signed up in this range, referrals excluded', 'Click to show only signed cases'],
        ['', 'Referrals', referralCount.toLocaleString('en-US'), 'marked referral, or a known AZ referral', ''],
        ['', 'Conversion Rate', pct(conversionRate), 'signed (by sign date, referrals excluded) ÷ leads (by created date)', ''],
        ['replace', 'To Replace', toReplace.value, toReplace.sub, toReplace.title],
        ['', 'Replacement Rate', pct(rep.rate), replacementRateNote(rep), ''],
        ['', 'Revenue', money(revenue), revenueNote, ''],
        ['', 'Ad Spent', adSpent ? money(adSpent) : dash, waOwn ? money(walkerSpent) + ' Walker’s campaign + ' + money(waOwn) + ' our W2 WA ads' : 'already spent in Walker’s campaign on these leads', ''],
        ['', 'Profit', money(profit), pct(margin) + ' margin · revenue − ad spend', ''],
        ['', 'CPL (Cost / Lead)', cpl ? money(cpl) : dash, 'ad spend ÷ leads', ''],
        ['', 'Budget Left', money(budgetLeft), pplBudgetNote, ''],
        ['', 'Cost / Case', costPerCase ? money(costPerCase) : dash, signed ? 'ad spend ÷ signed cases, referrals excluded' : 'no signed cases yet', ''],
        ['', 'Client CPC', cpcWithFee ? money(cpcWithFee) : dash, signed ? 'what the client pays per case · revenue ÷ signed cases' : 'no signed cases yet', ''],
      ];
    } else {
      // Agency (AZ) mixes two spend sources: the Main Landing Page's own Google/Meta campaigns
      // (attributed by campaign tag) and Walker's shared partner deduction for the Lead Prosper AZ
      // leads inside this same bucket (attributed by origin) — added together for one set of tiles.
      const googleSpend = spendRows.filter((r) => r.platform === 'Google').reduce((a, r) => a + r.spend, 0);
      const metaSpend = spendRows.filter((r) => r.platform === 'Meta').reduce((a, r) => a + r.spend, 0);
      const ownSpend = googleSpend + metaSpend;
      const partnerSpend = partnerDeduction(leads).total;
      const totalSpend = ownSpend + partnerSpend;
      const costsMeaningful = !state.filters.status;
      const cpl = total > 0 && costsMeaningful ? totalSpend / total : 0;
      const costPerCase = signed > 0 && costsMeaningful ? totalSpend / signed : 0;
      const noSplit = 'spend isn’t split by status';
      // Fee and budget belong to the contract as a whole, so they can't be narrowed to a campaign,
      // platform or status.
      const f = state.filters;
      const contractOk = !f.status && !f.campaign && !f.platform;
      const { fee: feeBeforeSept } = contractForRange();
      // Three invoiced tranches make up one combined ad-budget pool: $20,000 (9/9) + $48,750
      // (9/21, 65% of $75k) + $48,750 (10/21, 65% of a second $75k) = $117,500. Tracked from 9/9,
      // the first tranche's own start, not 9/21.
      // A running pool, always accumulating from 9/9 regardless of the picked range's start —
      // only the range's end matters (how much is left as of that date), defaulting to today when
      // no end is picked. The range's start is irrelevant here: picking "October" shouldn't hide
      // the spend that already happened between 9/9 and October.
      const budgetTo = state.range.end || toISO(pacificToday());
      const combinedAgencySpend = (from, to) => {
        const own = azOwnSpendRows().filter((r) => r.date >= from && r.date <= to).reduce((a, r) => a + r.spend, 0);
        const partner = partnerDeduction(state.leads.filter((l) => programOfLead(l) === 'agency' && l.createdDate >= from && l.createdDate <= to)).total;
        return own + partner;
      };
      const spendSinceSept = combinedAgencySpend(AD_BUDGET_FROM, budgetTo);
      const adBudgetLeft = AD_BUDGET_TOTAL - spendSinceSept;
      const adBudgetSplit = fifoRemaining(AD_BUDGET_PREVIOUS, AD_BUDGET_TOTAL, spendSinceSept);
      const adBudgetNote = adBudgetSplit.previousLeft > 0
        ? money(adBudgetSplit.previousLeft) + ' left to exhaust first'
        : 'previous exhausted — ' + money(adBudgetSplit.newLeft) + ' new budget left';
      // September's fee is each tranche's own rate (fee ÷ that invoice's total) applied to actual
      // ad spend in its window, intersected with whatever date range is picked above (unlike Ad
      // Budget Left, which deliberately ignores the range's start) — so spend outside the visible
      // range never contributes fee that isn't actually shown anywhere else on the page:
      //   9/9-9/20: 37.5% only. 9/21-10/8: both tranches are active, so 37.5% + 35%. 10/9 on
      //   (tranche 1 has ended): 35% only.
      const AD_TRANCHE1_END = '2026-10-08';
      const windowSpend = (winFrom, winTo) => {
        const from = state.range.start && state.range.start > winFrom ? state.range.start : winFrom;
        const to = winTo < budgetTo ? winTo : budgetTo;
        return from > to ? 0 : combinedAgencySpend(from, to);
      };
      const spendTranche1 = windowSpend(AD_BUDGET_FROM, AD_TRANCHE1_END);
      // From 10/1 on, the fee and budget are one $75k invoice's (see agencyInvoices).
      // An Agency invoice filter shows that invoice. All time, and every other range,
      // shows the invoice still open on the range's end (today, when no end is picked).
      const inv = selectedAgencyInvoice() || currentAgencyInvoice(budgetTo);
      const fee = inv ? inv.fee : feeBeforeSept + spendTranche1 * 0.375;
      const shortD = (iso) => Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10));
      const invFeeNote = inv ? inv.label + ' (from ' + shortD(inv.from) + ') · 35% of ' + money(inv.total) : 'monthly fee from the contract';
      const invBudgetNote = inv ? 'of ' + money(inv.budget) + ' · ' + inv.label + (inv.carriedIn > 0 ? ' · ' + money(inv.carriedIn) + ' carried over' : '') : adBudgetNote;
      const totalCost = totalSpend + fee;
      const cpcWithFee = signed > 0 && costsMeaningful && contractOk ? totalCost / signed : 0;
      const dash = '—';
      // Invoice 3's 188-lead target. The count is that invoice's own leads, so All time
      // still shows the ongoing cycle's progress next to the all-time total.
      const capCount = inv && inv.leadCap ? agencyInvoiceLeadCount(inv) : null;
      const capText = capCount == null ? '' : (
        capCount.toLocaleString('en-US') + ' / ' + inv.leadCap.toLocaleString('en-US') + ' target'
        + (capCount === total ? '' : ' · ' + inv.label)
      );
      const rejectedText = rejected ? rejected.toLocaleString('en-US') + ' rejected' : '';
      const leadSub = [capText, rejectedText].filter(Boolean).join(' · ');
      tiles = [
        ['leads', 'Total Leads', total.toLocaleString('en-US'), leadSub, 'Click to clear the filters'],
        ['', 'Cost / Lead', cpl ? money(cpl) : dash, costsMeaningful ? 'ad spend ÷ leads' : noSplit, ''],
        ['signed', 'Signed', signed.toLocaleString('en-US'), 'signed up in this range, referrals excluded', 'Click to show only signed cases'],
        ['', 'Referrals', referralCount.toLocaleString('en-US'), 'marked referral, or a known AZ referral', ''],
        ['', 'Conversion Rate', pct(conversionRate), 'signed (by sign date, referrals excluded) ÷ leads (by created date)', ''],
        ['', 'CPC (Cost / Case)', costPerCase ? money(costPerCase) : dash, !costsMeaningful ? noSplit : signed ? 'ad spend ÷ signed cases, referrals excluded' : 'no signed cases yet', ''],
        ['__break__'],
        ['', 'Ad Spend', money(totalSpend), money(ownSpend) + ' own ads + ' + money(partnerSpend) + ' Lead Prosper', ''],
        ['', 'Ad Budget Left', contractOk ? (inv ? (inv.left < 0 ? '-' : '') + '$' + Math.abs(inv.left).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : money(adBudgetLeft)) : dash, contractOk ? invBudgetNote : '', ''],
        ['', 'Marketing Fee', contractOk ? money(fee) : dash, contractOk ? invFeeNote : 'contract-level, not split by filter', ''],
        ['', 'Total Cost', contractOk ? money(totalCost) : dash, contractOk ? 'ad spend + marketing fee' : 'contract-level, not split by filter', ''],
        ['', 'Client CPC', cpcWithFee ? money(cpcWithFee) : dash, !costsMeaningful || !contractOk ? 'not split by filter' : signed ? 'what the client pays per case · ad spend + fee ÷ signed cases' : 'no signed cases yet', ''],
      ];
    }
    renderLayoutToolbar();
    const overrideOf = (label, layout) => (layout && layout.titles && layout.titles[label]) || {};
    const tileHtml = (layout) => ([key, label, value, sub, hint]) => {
      const o = overrideOf(label, layout);
      const selected = (key === 'signed' && state.filters.status === SIGNED) || (key === 'replace' && state.filters.replaceReason === 'all');
      const subHtml = key === 'replace' && replaceView
        ? '<div class="kpi-sub">' + replaceSubHtml(replaceView) + '</div>'
        : (sub || o.sub ? '<div class="kpi-sub">' + escapeHtml(o.sub || sub) + '</div>' : '');
      return '<div class="kpi' + (key ? ' is-clickable' : '') + (key === 'signed' || label === 'Profit' ? ' kpi--highlight' : '') + (selected ? ' is-selected' : '') + '"' + (key ? ' data-tile="' + key + '" title="' + escapeHtml(hint || '') + '"' : '') + '>' +
        '<div class="kpi-label">' + escapeHtml(o.title || label) + '</div>' +
        '<div class="kpi-value num">' + value + '</div>' +
        subHtml + '</div>';
    };

    // An admin-chosen tile order/hidden-set/renaming (or the working copy while Mark is editing)
    // replaces the hardcoded two-row grouping above with one flat, re-sortable list — '__break__'
    // markers only matter for the default, un-customized layout.
    const saved = state.layout[program];
    const editingThis = state.editingLayout && state.editProgram === program;
    if (editingThis || (saved && saved.order && saved.order.length)) {
      const flat = tiles.filter((t) => t[0] !== '__break__');
      if (editingThis) {
        if (!state.dragTileLayout) {
          state.dragTileLayout = {
            order: reorderByLabels(flat, (saved && saved.order) || []).map((t) => t[1]),
            hidden: Object.assign({}, saved && saved.hidden),
            titles: JSON.parse(JSON.stringify((saved && saved.titles) || {})),
          };
        }
        const layout = state.dragTileLayout;
        const ordered = reorderByLabels(flat, layout.order);
        const editHtml = ([, label, value, sub]) => {
          const o = overrideOf(label, layout);
          const hidden = !!layout.hidden[label];
          return '<div class="kpi is-draggable' + (hidden ? ' is-panel-hidden' : '') + '" draggable="true" data-drag-label="' + escapeHtml(label) + '">' +
            '<div class="kpi-drag-handle">⠿ drag <button type="button" data-hide-tile="' + escapeHtml(label) + '">' + (hidden ? 'Show' : 'Hide') + '</button></div>' +
            '<div class="kpi-label" contenteditable="true" data-tile-field="title" data-tile-label="' + escapeHtml(label) + '">' + escapeHtml(o.title || label) + '</div>' +
            '<div class="kpi-value num">' + value + '</div>' +
            '<div class="kpi-sub" contenteditable="true" data-tile-field="sub" data-tile-label="' + escapeHtml(label) + '">' + escapeHtml(o.sub || sub || '') + '</div></div>';
        };
        $('#kpi-row').className = 'kpi-row';
        $('#kpi-row').innerHTML = ordered.map(editHtml).join('');
      } else {
        const ordered = reorderByLabels(flat, saved.order).filter((t) => !(saved.hidden && saved.hidden[t[1]]));
        $('#kpi-row').className = 'kpi-row';
        $('#kpi-row').innerHTML = ordered.map(tileHtml(saved)).join('');
      }
      $('#kpi-row-2').hidden = true;
      $('#kpi-row-2').innerHTML = '';
      return;
    }

    const groups = [[]];
    for (const t of tiles) { if (t[0] === '__break__') groups.push([]); else groups[groups.length - 1].push(t); }
    $('#kpi-row').className = 'kpi-row' + (groups[0].length === 4 || groups[0].length === 5 ? ' kpi-row--' + groups[0].length : '');
    $('#kpi-row').innerHTML = groups[0].map(tileHtml(null)).join('');
    $('#kpi-row-2').hidden = groups.length < 2;
    $('#kpi-row-2').className = 'kpi-row' + (groups.length > 1 && groups[1].length === 5 ? ' kpi-row--5' : '');
    $('#kpi-row-2').innerHTML = groups.length > 1 ? groups[1].map(tileHtml(null)).join('') : '';
  }

  // Sorts tiles by a saved/working label order; tiles whose label isn't in `order` (e.g. a tile
  // added after the layout was last saved) keep their original relative order, appended at the end.
  // "CPC + Marketing Fee" was renamed "Client CPC" — carry a saved layout's position/hidden
  // state over to the new label (and drop any old custom title so the new name shows).
  function renameLegacyTile(layout) {
    if (!layout) return layout;
    // "CPC + Marketing Fee" was renamed "Client CPC". The PPL "Rejected" tile is now "To Replace"
    // and has to keep the spot a saved layout gave the old tile.
    const renames = [['CPC + Marketing Fee', 'Client CPC'], ['Rejected', 'To Replace']];
    for (const [OLD, NEW] of renames) {
      if (Array.isArray(layout.order)) layout.order = layout.order.map((l) => (l === OLD ? NEW : l));
      if (layout.hidden && OLD in layout.hidden) { layout.hidden[NEW] = layout.hidden[OLD]; delete layout.hidden[OLD]; }
      if (layout.titles) delete layout.titles[OLD];
    }
    return layout;
  }
  function reorderByLabels(list, order) {
    const idx = new Map((order || []).map((l, i) => [l, i]));
    return list
      .map((t, i) => ({ t, i }))
      .sort((a, b) => {
        const ia = idx.has(a.t[1]) ? idx.get(a.t[1]) : 1e9 + a.i;
        const ib = idx.has(b.t[1]) ? idx.get(b.t[1]) : 1e9 + b.i;
        return ia - ib;
      })
      .map((x) => x.t);
  }

  // Only Mark gets the drag UI; everyone else (other admins, clients) just sees whatever order he
  // last saved, with no button at all — same "only I can touch it, it still applies to everyone"
  // split as /api/visits being Mark-only server-side.
  function renderLayoutToolbar() {
    const canEdit = state.me && state.me.name === 'Mark';
    $('#kpi-toolbar').hidden = !canEdit;
    if (!canEdit) return;
    $('#layout-edit-btn').hidden = state.editingLayout;
    $('#layout-save-btn').hidden = !state.editingLayout;
    $('#layout-cancel-btn').hidden = !state.editingLayout;
  }

  // ================= whole-panel customization (order, visibility, renaming) ===================
  function emptyPanelLayout() { return { order: [], hidden: {}, titles: {} }; }

  function renderPanelToolbar() {
    const canEdit = state.me && state.me.name === 'Mark';
    $('#panel-toolbar').hidden = !canEdit;
    if (!canEdit) return;
    $('#panel-edit-btn').hidden = state.editingPanels;
    $('#panel-save-btn').hidden = !state.editingPanels;
    $('#panel-cancel-btn').hidden = !state.editingPanels;
  }

  // Runs after every other render* call: moves blocks into their saved (or working, mid-edit)
  // order, applies saved hide flags on top of whatever each panel's own render already decided
  // (never force-shows something that's conditionally hidden for the current program), applies
  // renamed titles/subtitles, and — only while editingPanels — adds the drag handle bar and makes
  // the title/subtitle directly editable.
  function applyPanelLayout() {
    renderPanelToolbar();
    const layout = state.editingPanels ? state.dragPanelLayout : (state.panelLayout || emptyPanelLayout());
    const idx = new Map((layout.order || []).map((id, i) => [id, i]));
    const blocks = PANEL_BLOCKS
      .map((b, i) => ({ b, el: $(b.el), i }))
      .filter((x) => x.el)
      .sort((x, y) => {
        const ix = idx.has(x.b.id) ? idx.get(x.b.id) : 1e9 + x.i;
        const iy = idx.has(y.b.id) ? idx.get(y.b.id) : 1e9 + y.i;
        return ix - iy;
      });

    for (const { b, el } of blocks) {
      el.parentNode.appendChild(el); // append in the sorted order, moving each to the end in turn

      if (layout.hidden && layout.hidden[b.id]) el.hidden = true;
      el.classList.toggle('is-panel-hidden', state.editingPanels && !!(layout.hidden && layout.hidden[b.id]));

      const override = layout.titles && layout.titles[b.id];
      const titleEl = b.title ? el.querySelector(b.title) : null;
      const subEl = b.sub ? el.querySelector(b.sub) : null;
      if (!state.editingPanels) {
        if (titleEl && override && override.title) titleEl.textContent = override.title;
        if (subEl && override && override.sub) subEl.textContent = override.sub;
        el.classList.remove('is-editing');
        const bar = el.querySelector(':scope > .panel-edit-bar');
        if (bar) bar.remove();
        if (titleEl) titleEl.removeAttribute('contenteditable');
        if (subEl) subEl.removeAttribute('contenteditable');
        continue;
      }

      // Edit mode: drag handle + hide toggle bar, and inline-editable title/subtitle.
      el.classList.add('is-editing');
      el.draggable = false; // the bar below is the drag handle, not the whole panel
      let bar = el.querySelector(':scope > .panel-edit-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'panel-edit-bar';
        bar.draggable = true;
        bar.dataset.dragPanel = b.id;
        bar.innerHTML = '⠿ drag to reorder <button type="button" data-hide-panel="' + b.id + '">' +
          (layout.hidden && layout.hidden[b.id] ? 'Show' : 'Hide') + '</button>';
        el.prepend(bar);
      } else {
        bar.querySelector('button').textContent = layout.hidden && layout.hidden[b.id] ? 'Show' : 'Hide';
      }
      el.hidden = false; // always visible while editing, so a hidden panel can still be re-shown
      // Re-apply any not-yet-saved edit before wiring contenteditable, so a render() triggered by
      // something else (dragging a different panel, say) doesn't blow away in-progress typing.
      if (titleEl) {
        if (override && override.title) titleEl.textContent = override.title;
        titleEl.setAttribute('contenteditable', 'true');
        titleEl.oninput = () => {
          if (!layout.titles[b.id]) layout.titles[b.id] = {};
          layout.titles[b.id].title = titleEl.textContent;
        };
      }
      if (subEl) {
        if (override && override.sub) subEl.textContent = override.sub;
        subEl.setAttribute('contenteditable', 'true');
        subEl.oninput = () => {
          if (!layout.titles[b.id]) layout.titles[b.id] = {};
          layout.titles[b.id].sub = subEl.textContent;
        };
      }
    }
  }

  // ================= shared SVG/tooltip helpers =================
  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }
  function niceMax(v) {
    if (v <= 0) return 10;
    const mag = Math.pow(10, Math.floor(Math.log10(v)));
    const norm = v / mag;
    const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    return step * mag;
  }
  function ensureTooltip(container) {
    let tip = container.querySelector('.viz-tooltip');
    if (!tip) { tip = document.createElement('div'); tip.className = 'viz-tooltip'; tip.hidden = true; container.appendChild(tip); }
    return tip;
  }
  function positionTooltip(tip, container, x, y) {
    const cw = container.clientWidth;
    tip.style.left = Math.min(x + 14, cw - tip.offsetWidth - 8) + 'px';
    tip.style.top = Math.max(y - 46, 4) + 'px';
  }

  // ================= line chart: daily Google vs Meta spend =================
  function renderSpendChart() {
    const container = $('#spend-chart');
    container.innerHTML = '';
    const pf = state.filters.platform;
    const legendItem = (name, color) =>
      '<button class="legend-item legend-btn' + (pf === name ? ' is-selected' : '') + (pf && pf !== name ? ' is-dim' : '') + '" data-platform="' + name + '" title="Click to filter by ' + name + '">' +
      '<span class="legend-swatch legend-swatch--line" style="background:' + color + '"></span>' + name + '</button>';
    $('#spend-legend').innerHTML = legendItem('Google', COLOR_GOOGLE) + legendItem('Meta', COLOR_META);

    const byDate = new Map();
    for (const r of spendFor('platform')) {
      if (!byDate.has(r.date)) byDate.set(r.date, { google: 0, meta: 0 });
      byDate.get(r.date)[r.platform === 'Google' ? 'google' : 'meta'] += r.spend;
    }
    const dates = [...byDate.keys()].sort();
    if (!dates.length) { container.innerHTML = '<div class="empty-msg">No spend recorded for this selection.</div>'; return; }

    const W = 900, H = 260, padL = 44, padR = 12, padT = 14, padB = 28;
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const maxVal = niceMax(Math.max(...dates.map((d) => Math.max(byDate.get(d).google, byDate.get(d).meta))));
    const x = (i) => padL + (dates.length === 1 ? innerW / 2 : (i / (dates.length - 1)) * innerW);
    const y = (v) => padT + innerH - (v / maxVal) * innerH;

    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', height: H, style: 'display:block;overflow:visible' });
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const v = (maxVal / steps) * i;
      const gy = y(v);
      svg.appendChild(svgEl('line', { class: 'viz-gridline', x1: padL, x2: W - padR, y1: gy, y2: gy }));
      const label = svgEl('text', { class: 'viz-axis-label', x: padL - 8, y: gy + 3, 'text-anchor': 'end' });
      label.textContent = '$' + Math.round(v).toLocaleString('en-US');
      svg.appendChild(label);
    }
    const labelEvery = Math.max(1, Math.ceil(dates.length / 6));
    dates.forEach((d, i) => {
      if (i % labelEvery !== 0 && i !== dates.length - 1) return;
      const label = svgEl('text', { class: 'viz-axis-label', x: x(i), y: H - 6, 'text-anchor': 'middle' });
      label.textContent = d.slice(5);
      svg.appendChild(label);
    });

    const linePath = (key) => dates.map((d, i) => (i === 0 ? 'M' : 'L') + x(i) + ',' + y(byDate.get(d)[key])).join(' ');
    const lineOpacity = (name) => (pf && pf !== name ? 0.18 : 1);
    svg.appendChild(svgEl('path', { d: linePath('google'), fill: 'none', stroke: COLOR_GOOGLE, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: lineOpacity('Google') }));
    svg.appendChild(svgEl('path', { d: linePath('meta'), fill: 'none', stroke: COLOR_META, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: lineOpacity('Meta') }));

    const crosshair = svgEl('line', { class: 'viz-crosshair', x1: 0, x2: 0, y1: padT, y2: H - padB, visibility: 'hidden' });
    const dotG = svgEl('circle', { r: 4, fill: COLOR_GOOGLE, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
    const dotM = svgEl('circle', { r: 4, fill: COLOR_META, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' });
    svg.appendChild(crosshair); svg.appendChild(dotG); svg.appendChild(dotM);

    const hitW = innerW / Math.max(1, dates.length - 1 || 1);
    const tip = ensureTooltip(container);
    dates.forEach((d, i) => {
      const rect = svgEl('rect', { class: 'bar-hover-rect is-clickable', x: x(i) - hitW / 2, y: padT, width: hitW, height: innerH });
      rect.addEventListener('mouseenter', () => {
        const v = byDate.get(d);
        crosshair.setAttribute('x1', x(i)); crosshair.setAttribute('x2', x(i)); crosshair.setAttribute('visibility', 'visible');
        dotG.setAttribute('cx', x(i)); dotG.setAttribute('cy', y(v.google)); dotG.setAttribute('visibility', 'visible');
        dotM.setAttribute('cx', x(i)); dotM.setAttribute('cy', y(v.meta)); dotM.setAttribute('visibility', 'visible');
        tip.innerHTML = '<div class="t-date">' + d + '</div>' +
          '<div class="t-row"><span><span class="legend-swatch" style="background:' + COLOR_GOOGLE + ';display:inline-block;margin-right:5px"></span>Google</span><strong>' + money(v.google) + '</strong></div>' +
          '<div class="t-row"><span><span class="legend-swatch" style="background:' + COLOR_META + ';display:inline-block;margin-right:5px"></span>Meta</span><strong>' + money(v.meta) + '</strong></div>' +
          '<div class="t-hint">Click to filter to this day</div>';
        tip.hidden = false;
        positionTooltip(tip, container, (x(i) / W) * container.clientWidth, y(Math.max(v.google, v.meta)));
      });
      rect.addEventListener('mouseleave', () => { crosshair.setAttribute('visibility', 'hidden'); dotG.setAttribute('visibility', 'hidden'); dotM.setAttribute('visibility', 'hidden'); tip.hidden = true; });
      rect.addEventListener('click', () => { setRange('custom', d, d); render(); });
      svg.appendChild(rect);
    });

    container.style.position = 'relative';
    container.appendChild(svg);
  }

  // ================= grouped bar chart: leads vs signed cases per month =================
  function renderBarChart() {
    const container = $('#bar-chart');
    container.innerHTML = '';
    $('#bar-legend').innerHTML =
      '<span class="legend-item"><span class="legend-swatch" style="background:' + COLOR_LEADS + '"></span>Leads</span>' +
      '<span class="legend-item"><span class="legend-swatch" style="background:' + COLOR_CASES + '"></span>Signed Cases</span>';

    // Months outside the chosen dates stay on screen (dimmed) so another month is one click away.
    // Leads bucket by Created Date (when the lead came in); signed cases bucket by Signed Up Date
    // (when it actually signed) — a lead created in one month can sign in a later one, so these
    // are two independently-keyed passes over the same month map, not one pass sharing a key.
    const byMonth = new Map();
    const bump = (key, field) => {
      if (!key) return;
      if (!byMonth.has(key)) byMonth.set(key, { leads: 0, cases: 0 });
      byMonth.get(key)[field]++;
    };
    for (const l of leadsFor(null, true, 'lead')) {
      if (l.createdDate) bump(l.createdDate.slice(0, 7), 'leads');
    }
    for (const l of leadsFor(null, true, 'signed')) {
      if (isSignedCase(l) && l.signedUpDate) bump(l.signedUpDate.slice(0, 7), 'cases');
    }
    const months = [...byMonth.keys()].sort();
    if (!months.length) { container.innerHTML = '<div class="empty-msg">No leads for this selection.</div>'; return; }
    const { start, end } = state.range;
    const monthInRange = (m) => {
      const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
      return (!end || toISO(startOfMonth(y, mo)) <= end) && (!start || toISO(endOfMonth(y, mo)) >= start);
    };

    const W = 560, H = 260, padL = 34, padR = 10, padT = 14, padB = 30;
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const maxVal = niceMax(Math.max(...months.map((m) => byMonth.get(m).leads)));
    const groupW = innerW / months.length;
    const barW = Math.min(22, groupW * 0.32);
    const yOf = (v) => padT + innerH - (v / maxVal) * innerH;

    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', height: H, style: 'display:block;overflow:visible' });
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const v = (maxVal / steps) * i;
      const gy = yOf(v);
      svg.appendChild(svgEl('line', { class: 'viz-gridline', x1: padL, x2: W - padR, y1: gy, y2: gy }));
      const label = svgEl('text', { class: 'viz-axis-label', x: padL - 6, y: gy + 3, 'text-anchor': 'end' });
      label.textContent = Math.round(v);
      svg.appendChild(label);
    }

    const tip = ensureTooltip(container);
    const monthName = (m) => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1).toLocaleDateString('en-US', { month: 'short' });
    months.forEach((m, i) => {
      const cx = padL + groupW * i + groupW / 2;
      const v = byMonth.get(m);
      const gap = 3;
      const on = monthInRange(m);
      const g = svgEl('g', { opacity: on ? 1 : 0.3 });
      g.appendChild(svgEl('rect', { x: cx - barW - gap / 2, y: yOf(v.leads), width: barW, height: innerH - (yOf(v.leads) - padT), rx: 3, fill: COLOR_LEADS }));
      g.appendChild(svgEl('rect', { x: cx + gap / 2, y: yOf(v.cases), width: barW, height: innerH - (yOf(v.cases) - padT), rx: 3, fill: COLOR_CASES }));
      svg.appendChild(g);
      const label = svgEl('text', { class: 'viz-axis-label', x: cx, y: H - 8, 'text-anchor': 'middle' });
      label.textContent = monthName(m);
      svg.appendChild(label);

      const hit = svgEl('rect', { class: 'bar-hover-rect is-clickable', x: padL + groupW * i, y: padT, width: groupW, height: innerH });
      hit.addEventListener('mouseenter', () => {
        tip.innerHTML = '<div class="t-date">' + monthName(m) + ' ' + m.slice(0, 4) + '</div>' +
          '<div class="t-row"><span><span class="legend-swatch" style="background:' + COLOR_LEADS + ';display:inline-block;margin-right:5px"></span>Leads</span><strong>' + v.leads + '</strong></div>' +
          '<div class="t-row"><span><span class="legend-swatch" style="background:' + COLOR_CASES + ';display:inline-block;margin-right:5px"></span>Signed Cases</span><strong>' + v.cases + '</strong></div>' +
          '<div class="t-hint">Click to filter to this month</div>';
        tip.hidden = false;
        positionTooltip(tip, container, (cx / W) * container.clientWidth, yOf(v.leads));
      });
      hit.addEventListener('mouseleave', () => { tip.hidden = true; });
      hit.addEventListener('click', () => {
        const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
        if (state.range.key === m) clearRange(); else setRange(m, toISO(startOfMonth(y, mo)), toISO(endOfMonth(y, mo)));
        render();
      });
      svg.appendChild(hit);
    });

    container.style.position = 'relative';
    container.appendChild(svg);
  }

  // ================= donut chart: leads by status =================
  function renderPieChart() {
    const container = $('#pie-chart');
    container.innerHTML = '';
    const leads = leadsFor('status');
    if (!leads.length) { container.innerHTML = '<div class="empty-msg">No leads for this selection.</div>'; return; }

    const groups = statusGroups(leads);
    const top = groups.slice(0, 4);
    const otherCount = groups.slice(4).reduce((a, [, c]) => a + c, 0);
    const slices = otherCount > 0 ? [...top, [OTHER_STATUSES, otherCount]] : top;
    const sliceName = (key) => (key === OTHER_STATUSES ? 'Other' : key);
    const total = leads.length;
    const sf = state.filters.status;
    const isSelected = (key) => sf === key || (sf === SIGNED && isSignedStatus(key));

    const size = 220, cx = size / 2, cy = size / 2, rOuter = 92, rInner = 58;
    const svg = svgEl('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size });
    let angle = -Math.PI / 2;
    const tip = ensureTooltip(container);
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;align-items:center;gap:22px;flex-wrap:wrap;justify-content:center';

    slices.forEach(([key, count], i) => {
      const frac = count / total;
      const a0 = angle, a1 = angle + frac * Math.PI * 2;
      angle = a1;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p0o = [cx + rOuter * Math.cos(a0), cy + rOuter * Math.sin(a0)];
      const p1o = [cx + rOuter * Math.cos(a1), cy + rOuter * Math.sin(a1)];
      const p0i = [cx + rInner * Math.cos(a1), cy + rInner * Math.sin(a1)];
      const p1i = [cx + rInner * Math.cos(a0), cy + rInner * Math.sin(a0)];
      const d = frac >= 0.9999
        ? ['M', cx, cy - rOuter, 'A', rOuter, rOuter, 0, 1, 1, cx - 0.01, cy - rOuter, 'L', cx - 0.01, cy - rInner, 'A', rInner, rInner, 0, 1, 0, cx, cy - rInner, 'Z'].join(' ')
        : ['M', p0o.join(','), 'A', rOuter, rOuter, 0, large, 1, p1o.join(','), 'L', p0i.join(','), 'A', rInner, rInner, 0, large, 0, p1i.join(','), 'Z'].join(' ');
      const dim = sf && !isSelected(key);
      const path = svgEl('path', { d, class: 'is-clickable', fill: STATUS_COLORS[i % STATUS_COLORS.length], stroke: 'var(--surface)', 'stroke-width': 2, opacity: dim ? 0.3 : 1 });
      path.addEventListener('mouseenter', (e) => {
        tip.innerHTML = '<div class="t-row"><span><span class="legend-swatch" style="background:' + STATUS_COLORS[i % STATUS_COLORS.length] + ';display:inline-block;margin-right:5px"></span>' + escapeHtml(sliceName(key)) + '</span><strong>' + count + ' (' + pct((count / total) * 100) + ')</strong></div><div class="t-hint">Click to filter to this status</div>';
        tip.hidden = false;
        const rect = container.getBoundingClientRect();
        positionTooltip(tip, container, e.clientX - rect.left, e.clientY - rect.top);
      });
      path.addEventListener('mousemove', (e) => { const rect = container.getBoundingClientRect(); positionTooltip(tip, container, e.clientX - rect.left, e.clientY - rect.top); });
      path.addEventListener('mouseleave', () => { tip.hidden = true; });
      path.addEventListener('click', () => { tip.hidden = true; toggleFilter('status', key); });
      svg.appendChild(path);
    });

    const centerVal = svgEl('text', { class: 'pie-center-label', x: cx, y: cy - 2, 'font-size': 26 });
    centerVal.textContent = total.toLocaleString('en-US');
    const centerSub = svgEl('text', { class: 'pie-center-sub', x: cx, y: cy + 16 });
    centerSub.textContent = 'leads';
    svg.appendChild(centerVal); svg.appendChild(centerSub);

    const legend = document.createElement('div');
    legend.innerHTML = slices.map(([key, count], i) =>
      '<button class="legend-item legend-btn' + (isSelected(key) ? ' is-selected' : '') + (sf && !isSelected(key) ? ' is-dim' : '') + '" data-status="' + escapeHtml(key) + '" style="display:flex;margin-bottom:7px"><span class="legend-swatch" style="background:' + STATUS_COLORS[i % STATUS_COLORS.length] + '"></span>' + escapeHtml(sliceName(key)) + ' &middot; ' + count + '</button>'
    ).join('');

    container.style.position = 'relative';
    wrap.appendChild(svg); wrap.appendChild(legend);
    container.appendChild(wrap);
    container.appendChild(tip);
  }

  // ================= performance by campaign =================
  function renderCampaigns() {
    const spendRows = spendFor('campaign');
    const leadRows = leadsFor('campaign');
    const selected = state.filters.campaign;
    const byCampaign = new Map();
    const get = (name, platform) => {
      if (!byCampaign.has(name)) byCampaign.set(name, { name, platform: platform || '', spend: 0, leads: 0, first: '9999', last: '' });
      const row = byCampaign.get(name);
      if (platform && !row.platform) row.platform = platform;
      return row;
    };
    for (const r of spendRows) {
      const row = get(r.campaign, r.platform);
      row.spend += r.spend;
      if (r.date < row.first) row.first = r.date;
      if (r.date > row.last) row.last = r.date;
    }
    let unattributed = 0;
    for (const l of leadRows) { if (!l.campaign) unattributed++; else get(l.campaign).leads++; }

    const rows = [...byCampaign.values()].filter((r) => r.spend > 0 || r.leads > 0).sort((a, b) => b.spend - a.spend);
    const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
    const totalLeads = rows.reduce((s, r) => s + r.leads, 0) + unattributed;
    $('#campaign-sub').textContent = rows.length ? rows.length + ' campaigns · click a row to filter' : '';
    $('#campaign-empty').hidden = rows.length > 0 || unattributed > 0;
    if (!rows.length && !unattributed) { $('#campaign-body').innerHTML = ''; return; }

    const cls = (key) => 'is-clickable' + (selected === key ? ' is-selected' : selected ? ' is-dim' : '');
    const tag = (p) => p ? '<button class="platform-tag platform-tag--' + p.toLowerCase() + (state.filters.platform === p ? ' is-selected' : '') + '" data-platform="' + p + '" title="Click to filter by ' + p + '">' + escapeHtml(p) + '</button>' : '—';
    let html = rows.map((r) => (
      '<tr class="' + cls(r.name) + '" data-campaign="' + escapeHtml(r.name) + '">' +
        '<td><div class="name-cell">' + escapeHtml(r.name) + '</div>' + (r.first <= r.last ? '<div class="email-cell">' + escapeHtml(r.first) + ' → ' + escapeHtml(r.last) + '</div>' : '') + '</td>' +
        '<td>' + tag(r.platform) + '</td>' +
        '<td class="td-num num">' + money(r.spend) + '</td>' +
        '<td class="td-num num">' + r.leads.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + (r.leads > 0 && r.spend > 0 ? money(r.spend / r.leads) : '—') + '</td>' +
        '<td class="td-num num">' + (totalSpend > 0 ? pct((r.spend / totalSpend) * 100) : '—') + '</td>' +
      '</tr>'
    )).join('');
    if (unattributed > 0) {
      html += '<tr class="row-muted ' + cls(NO_CAMPAIGN) + '" data-campaign="' + NO_CAMPAIGN + '"><td><div class="name-cell">No campaign tag</div><div class="email-cell">leads without a UTM campaign</div></td><td>—</td><td class="td-num num">—</td><td class="td-num num">' + unattributed.toLocaleString('en-US') + '</td><td class="td-num num">—</td><td class="td-num num">—</td></tr>';
    }
    html += '<tr class="row-total"><td>Total</td><td></td><td class="td-num num">' + money(totalSpend) + '</td><td class="td-num num">' + totalLeads.toLocaleString('en-US') + '</td><td class="td-num num">' + (totalLeads > 0 && totalSpend > 0 ? money(totalSpend / totalLeads) : '—') + '</td><td class="td-num num">' + (totalSpend > 0 ? '100%' : '—') + '</td></tr>';
    $('#campaign-body').innerHTML = html;
  }

  // ================= leads by program (OG / Agency / PPL) =================
  function renderPrograms() {
    const leads = leadsFor('program');
    // Signed, same as renderKpis: by Signed Up Date, ignoring the Created Date range, but still
    // split per program.
    const signedLeads = leadsFor('program', true).filter((l) => isSignedCase(l) && inRange(l.signedUpDate));
    const signedGroups = new Map(PROGRAMS.map((p) => [p.key, []]));
    for (const l of signedLeads) signedGroups.get(programOfSigned(l)).push(l);
    const selected = state.filters.program;
    const groups = new Map(PROGRAMS.map((p) => [p.key, []]));
    for (const l of leads) {
      const bucket = groups.get(programOfLead(l));
      if (bucket) bucket.push(l);
    }
    const pplView = state.filters.program === 'ppl';
    const metricHead = $('#program-metric-th');
    if (metricHead) metricHead.textContent = pplView ? 'To replace' : 'Rejected';
    const cls = (key, empty) => 'is-clickable' + (empty ? ' row-muted' : '') + (selected === key ? ' is-selected' : selected ? ' is-dim' : '');
    const rejectedCount = (list) => list.filter((l) => statusClass(l.status) === 'status-pill--rejected').length;
    const metricCell = (key, list) => {
      // On the PPL tab the column is to-replace. Agency's rejected count stays on the Agency tab.
      if (!pplView) return '<td class="td-num num">' + rejectedCount(list).toLocaleString('en-US') + '</td>';
      if (key !== 'ppl') return '<td class="td-num num">—</td>';
      const shown = toReplaceDisplay(replacementOf(list, selectedInvoice()));
      return '<td class="td-num" title="' + escapeHtml(shown.title) + '"><div class="num">' + escapeHtml(shown.value) + '</div><div class="panel-sub">' + escapeHtml(shown.sub) + '</div></td>';
    };
    const line = (key, list) => {
      const signed = signedGroups.get(key).length;
      return '<tr class="' + cls(key, list.length === 0) + '" data-program="' + key + '"><td class="name-cell">' + escapeHtml(programLabel(key)) + '</td>' +
        '<td class="td-num num">' + list.length.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + signed.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + (list.length ? pct((signed / list.length) * 100) : '—') + '</td>' +
        metricCell(key, list) + '</tr>';
    };
    let html = '';
    for (const [key, list] of groups) html += line(key, list);
    const signedAll = signedLeads.length;
    let totalMetric;
    if (pplView) {
      const shown = toReplaceDisplay(replacementOf(groups.get('ppl') || [], selectedInvoice()));
      totalMetric = '<td class="td-num"><div class="num">' + escapeHtml(shown.value) + '</div><div class="panel-sub">' + escapeHtml(shown.sub) + '</div></td>';
    } else {
      totalMetric = '<td class="td-num num">' + rejectedCount(leads).toLocaleString('en-US') + '</td>';
    }
    html += '<tr class="row-total"><td>Total</td><td class="td-num num">' + leads.length.toLocaleString('en-US') + '</td><td class="td-num num">' + signedAll.toLocaleString('en-US') + '</td><td class="td-num num">' + (leads.length ? pct((signedAll / leads.length) * 100) : '—') + '</td>' + totalMetric + '</tr>';
    $('#source-body').innerHTML = html;
  }

  // ================= period comparison (independent of the date-range picker) =================
  // Each period is [start, end] inclusive, computed off today's Pacific date, not state.range.
  function comparisonWindows(key) {
    const today = pacificToday();
    const thisMon = mondayOf(today);
    if (key === 'thisweek_lastweek') {
      const lastMon = addDays(thisMon, -7), lastSun = addDays(lastMon, 6);
      return { a: { start: toISO(lastMon), end: toISO(lastSun), label: 'Last week' }, b: { start: toISO(thisMon), end: toISO(today), label: 'This week' } };
    }
    if (key === 'lastweek_weekbefore') {
      const lastMon = addDays(thisMon, -7), lastSun = addDays(lastMon, 6);
      const beforeMon = addDays(lastMon, -7), beforeSun = addDays(beforeMon, 6);
      return { a: { start: toISO(beforeMon), end: toISO(beforeSun), label: 'Week before last' }, b: { start: toISO(lastMon), end: toISO(lastSun), label: 'Last week' } };
    }
    // thismonth_lastmonth
    const y = today.getFullYear(), m = today.getMonth() + 1;
    const lastM = m === 1 ? 12 : m - 1, lastY = m === 1 ? y - 1 : y;
    return {
      a: { start: toISO(startOfMonth(lastY, lastM)), end: toISO(endOfMonth(lastY, lastM)), label: 'Last month' },
      b: { start: toISO(startOfMonth(y, m)), end: toISO(today), label: 'This month' },
    };
  }
  // Every metric a program's own KPI tiles show, recomputed for an arbitrary window instead of
  // the page's main date-range picker — same formulas as renderKpis, just parametrized by
  // win.start/win.end so two different periods can be computed side by side.
  function agencyFinancialsForWindow(win) {
    const leads = state.leads.filter((l) => programOfLead(l) === 'agency' && l.createdDate >= win.start && l.createdDate <= win.end);
    const total = leads.length;
    // Signed by Signed Up Date within the window, not Created Date — same rule as renderKpis.
    const signed = state.leads.filter((l) => programOfSigned(l) === 'agency' && isSignedCase(l) && !isReferral(l) && l.signedUpDate >= win.start && l.signedUpDate <= win.end).length;
    const rejected = leads.filter((l) => statusClass(l.status) === 'status-pill--rejected').length;
    const ownSpend = azOwnSpendRows().filter((r) => r.date >= win.start && r.date <= win.end).reduce((a, r) => a + r.spend, 0);
    const partnerSpend = partnerDeduction(leads).total;
    const totalSpend = ownSpend + partnerSpend;
    const cpl = total > 0 ? totalSpend / total : 0;
    const costPerCase = signed > 0 ? totalSpend / signed : 0;
    const { fee: feeBeforeSept } = contractForRange({ start: win.start, end: win.end });
    const budgetTo = win.end;
    const combinedAgencySpend = (from, to) => {
      const own = azOwnSpendRows().filter((r) => r.date >= from && r.date <= to).reduce((a, r) => a + r.spend, 0);
      const partner = partnerDeduction(state.leads.filter((l) => programOfLead(l) === 'agency' && l.createdDate >= from && l.createdDate <= to)).total;
      return own + partner;
    };
    // The invoice open on the window's end. Its left already includes own AZ ads and the
    // Lead Prosper / WAGENCY AZ share, the same pair the Ad Spend tile adds.
    const openInv = currentAgencyInvoice(budgetTo);
    const adBudgetLeft = openInv ? openInv.left : AD_BUDGET_TOTAL - combinedAgencySpend(AD_BUDGET_FROM, budgetTo);
    const AD_TRANCHE1_END = '2026-10-08';
    const windowSpend = (winFrom, winTo) => {
      const from = win.start && win.start > winFrom ? win.start : winFrom;
      const to = winTo < budgetTo ? winTo : budgetTo;
      return from > to ? 0 : combinedAgencySpend(from, to);
    };
    const fee = openInv ? openInv.fee : feeBeforeSept + windowSpend(AD_BUDGET_FROM, AD_TRANCHE1_END) * 0.375;
    const totalCost = totalSpend + fee;
    return {
      'Total Leads': total, 'Signed Cases': signed, 'Conversion Rate': total ? (signed / total) * 100 : 0, 'Rejected': rejected,
      'Cost / Lead': cpl, 'CPC (Cost / Case)': costPerCase, 'Ad Spend': totalSpend, 'Ad Budget Left': adBudgetLeft,
      'Marketing Fee': fee, 'Total Cost': totalCost, 'Client CPC': signed > 0 ? totalCost / signed : 0,
    };
  }
  function pplFinancialsForWindow(win) {
    const leads = state.leads.filter((l) => programOfLead(l) === 'ppl' && l.createdDate >= win.start && l.createdDate <= win.end);
    const total = leads.length;
    // Signed by Signed Up Date within the window, not Created Date — same rule as renderKpis.
    const signed = state.leads.filter((l) => programOfSigned(l) === 'ppl' && isSignedCase(l) && !isReferral(l) && l.signedUpDate >= win.start && l.signedUpDate <= win.end).length;
    const rep = replacementOf(leads, null);
    const toReplace = rep.flagged;
    const waOwn = waOwnDays(win.start, win.end).total;
    const walker = ClientMath.dropWalkerWaFullDays(partnerDeduction(leads));
    const walkerFull = ClientMath.walkerWaFullSpend(state.walker, { from: win.start, to: win.end });
    const adSpent = walker.total + walkerFull.total + waOwn;
    const cpl = total > 0 ? adSpent / total : 0;
    const revenue = PPL_PRICE_PER_LEAD * billableLeadCount(leads);
    const budgetLeft = invoiceBudget(pplCurrentInvoice(win.end)).left;
    const costPerCase = signed > 0 ? adSpent / signed : 0;
    const profit = revenue - adSpent;
    return {
      'Total Leads': total, 'Signed Cases': signed, 'Conversion Rate': total ? (signed / total) * 100 : 0, 'To Replace': toReplace,
      'Replacement Rate': rep.rate, 'Revenue': revenue, 'Ad Spent': adSpent, 'Profit': profit, 'CPL (Cost / Lead)': cpl,
      'Budget Left': budgetLeft, 'Cost / Case': costPerCase, 'Client CPC': signed > 0 ? revenue / signed : 0,
    };
  }
  function periodMetrics(win) {
    return state.filters.program === 'ppl' ? pplFinancialsForWindow(win) : agencyFinancialsForWindow(win);
  }

  const COMPARE_PCT_METRICS = new Set(['Conversion Rate', 'Replacement Rate']);
  const COMPARE_MONEY_METRICS = new Set([
    'Cost / Lead', 'CPC (Cost / Case)', 'Ad Spend', 'Ad Budget Left', 'Marketing Fee', 'Total Cost', 'Client CPC',
    'Revenue', 'Ad Spent', 'Profit', 'CPL (Cost / Lead)', 'Budget Left', 'Cost / Case',
  ]);
  function renderComparison() {
    const key = $('#compare-select').value;
    const { a, b } = comparisonWindows(key);
    $('#compare-th-a').textContent = a.label;
    $('#compare-th-b').textContent = b.label;
    $('#compare-program-label').textContent = programLabel(state.filters.program);
    const ma = periodMetrics(a), mb = periodMetrics(b);
    const fmt = (metric, v) => (COMPARE_PCT_METRICS.has(metric) ? pct(v) : COMPARE_MONEY_METRICS.has(metric) ? money(v) : v.toLocaleString('en-US'));
    const rows = Object.keys(ma).map((metric) => {
      const va = ma[metric], vb = mb[metric];
      const diff = vb - va;
      const diffPct = va ? (diff / va) * 100 : (vb ? 100 : 0);
      const sign = diff > 0 ? '+' : diff < 0 ? '-' : '';
      const absDiffPct = Math.abs(diffPct).toLocaleString('en-US', { maximumFractionDigits: 1 });
      let changeText;
      if (COMPARE_PCT_METRICS.has(metric)) changeText = sign + Math.abs(diff).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' pt';
      else if (COMPARE_MONEY_METRICS.has(metric)) changeText = sign + money(Math.abs(diff)) + ' (' + sign + absDiffPct + '%)';
      else changeText = sign + Math.abs(diff).toLocaleString('en-US') + ' (' + sign + absDiffPct + '%)';
      const changeCls = diff > 0 ? 'compare-up' : diff < 0 ? 'compare-down' : '';
      return '<tr><td class="name-cell">' + escapeHtml(metric) + '</td>' +
        '<td class="td-num num">' + fmt(metric, va) + '</td>' +
        '<td class="td-num num">' + fmt(metric, vb) + '</td>' +
        '<td class="td-num num ' + changeCls + '">' + escapeHtml(changeText) + '</td></tr>';
    }).join('');
    $('#compare-body').innerHTML = rows;
  }

  // ================= status summary (full breakdown of raw CRM status values) =================
  function renderStatusSummary() {
    const ppl = state.filters.program === 'ppl';
    const leads = leadsFor(ppl ? 'summary' : 'status');
    const total = leads.length;
    const sub = document.querySelector('#status-summary-panel .panel-sub');
    if (sub) sub.textContent = ppl ? 'to replace, then the other statuses' : 'click a row to filter by status';
    const sf = state.filters.status;
    const isSelected = (key) => sf === key || (sf === SIGNED && isSignedStatus(key));
    const row = ([key, count]) => '<tr class="is-clickable' + (isSelected(key) ? ' is-selected' : sf ? ' is-dim' : '') + '" data-status-row="' + escapeHtml(key) + '"><td class="name-cell">' + escapeHtml(key) + '</td>' +
      '<td class="td-num num">' + count.toLocaleString('en-US') + '</td>' +
      '<td class="td-num num">' + (total ? pct((count / total) * 100) : '—') + '</td></tr>';
    // PPL no longer has a Rejected row. Out of state and invalid phone take that place.
    let html = '';
    if (ppl) {
      const rep = replacementOf(leads, selectedInvoice());
      const rf = state.filters.replaceReason;
      const reasonRow = (label, count, key) => '<tr class="is-clickable' + (rf === key ? ' is-selected' : rf ? ' is-dim' : '') + '" data-replace-row="' + key + '"><td class="name-cell">' + escapeHtml(label) + '</td>' +
        '<td class="td-num num">' + count.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + (total ? pct((count / total) * 100) : '—') + '</td></tr>';
      html += reasonRow('Out of state', rep.outOfState, 'out');
      html += reasonRow('Invalid phone', rep.invalidPhone, 'phone');
    }
    const groups = statusGroups(leads).filter(([key]) => !(ppl && /reject/i.test(key)));
    html += groups.map(row).join('');
    html += '<tr class="row-total"><td>Total</td><td class="td-num num">' + total.toLocaleString('en-US') + '</td><td class="td-num num">' + (total ? '100%' : '—') + '</td></tr>';
    $('#status-summary-body').innerHTML = html;
  }

  // ================= program tabs (All / OG / Agency / PPL) =================
  function renderSegmentTabs() {
    const base = leadsFor('program');
    const counts = { og: 0, agency: 0, ppl: 0 };
    for (const l of base) if (counts[programOfLead(l)] != null) counts[programOfLead(l)]++;
    const sel = state.filters.program;
    const tab = (key, label, n) => '<button class="segment-tab' + (sel === key ? ' is-active' : '') + '" data-segment="' + key + '">' + escapeHtml(label) + '<span class="n">' + n.toLocaleString('en-US') + '</span></button>';
    $('#segment-tabs').innerHTML = PROGRAMS.map((p) => tab(p.key, p.label, counts[p.key])).join('');

    // PPL has no ad spend or campaigns of its own, so the spend chart and campaign table don't
    // apply there. Agency does (the Main Landing Page's own Google/Meta campaigns), so it keeps them.
    const noSpend = sel === 'ppl';
    $('#spend-panel').hidden = noSpend;
    $('#campaign-panel').hidden = noSpend;
    const note = $('#program-note');
    note.hidden = false;
    note.innerHTML = sel === 'agency'
      ? '<strong>Agency</strong> combines the Main Landing Page&rsquo;s own campaigns with Lead Prosper leads from the Walker Agency AZ campaign &mdash; both are the AZ side of the business. The spend chart and campaign table below cover the Main Landing Page only; Lead Prosper AZ leads have no campaign of their own, only Sasooness&rsquo;s share of Walker&rsquo;s shared spend (see below).'
      : '<strong>PPL</strong> means the Pay Per Lead model for Washington. The lead total is every Lead Prosper WA and OG WA lead. Signed cases also include an LS045 case in Washington that missed those tabs. Ad spend here is Sasooness’s share of Walker’s shared campaign, not our own ad account.';
  }

  // ================= lead details table (secondary) =================
  function renderChips() {
    const base = leadsFor('status');
    const counts = { Signed: 0, Rejected: 0, Reviewing: 0 };
    for (const l of base) counts[statusBucket(l)]++;
    // Signed counts by Signed Up Date in the range, matching the Signed Cases tile.
    counts.Signed = leadsFor('status', true, 'signed').filter((l) => isSignedCase(l) && inRange(l.signedUpDate)).length;
    const sf = state.filters.status;
    const chips = ['<button class="chip' + (!sf ? ' is-active' : '') + '" data-status="">All<span class="n">' + base.length + '</span></button>']
      .concat(['Signed', 'Rejected', 'Reviewing'].map((b) =>
        '<button class="chip' + (sf === b ? ' is-active' : '') + '" data-status="' + b + '">' + b + '<span class="n">' + counts[b] + '</span></button>'
      ));
    $('#status-chips').innerHTML = chips.join('');
    const full = $('#status-chips-full');
    if (full) full.innerHTML = chips.join('');
  }

  // Cost per lead for each lead: a partner (Agency/PPL) lead carries its Walker campaign's cost per
  // lead on the day it reached Sasooness (all leads, regardless of status); an OG lead carries its own
  // campaign's spend divided by that campaign's leads, the same figure as the campaign table.
  function cplMaps() {
    const walker = new Map(); // campaignId|date -> that day's cost per lead
    for (const r of state.walker.spendDaily) {
      const n = state.walker.leadsDaily.filter((x) => x.campaignId === r.campaignId && x.date === r.date).reduce((t, x) => t + x.leads, 0);
      if (n > 0 && r.spend > 0) walker.set(r.campaignId + '|' + r.date, r.spend / n);
    }
    const spendBy = new Map(), leadsBy = new Map();
    for (const r of spendFor('campaign')) spendBy.set(r.campaign, (spendBy.get(r.campaign) || 0) + r.spend);
    for (const l of leadsFor('campaign')) if (l.campaign) leadsBy.set(l.campaign, (leadsBy.get(l.campaign) || 0) + 1);
    const og = new Map();
    for (const [name, spend] of spendBy) { const n = leadsBy.get(name) || 0; if (n > 0 && spend > 0) og.set(name, spend / n); }
    const waDay = new Map(waOwnDays().days.filter((d) => d.cpl).map((d) => [d.date, d.cpl]));
    return { walker, og, waDay };
  }

  function stateCell(l) {
    const st = (l.state || '').trim();
    const loc = (l.caseLocation || '').trim();
    if (!st && !loc) return '—';
    if (loc && loc.toUpperCase() !== st.toUpperCase()) {
      return escapeHtml(st || '—') + '<div class="email-cell">' + escapeHtml(loc) + '</div>';
    }
    return escapeHtml(st || loc);
  }
  function renderReplaceChips() {
    const cur = state.filters.replaceReason || '';
    const opts = [['', 'All'], ['all', 'To replace'], ['out', 'Out of state'], ['phone', 'Invalid phone']];
    let html = opts.map(([key, label]) =>
      '<button type="button" class="chip' + (cur === key ? ' is-active' : '') + '" data-replace="' + key + '">' + escapeHtml(label) + '</button>'
    ).join('');
    if (cur) html += '<button type="button" class="chip" data-clear="replaceReason">Clear</button>';
    const el = $('#replace-chips');
    const elFull = $('#replace-chips-full');
    if (el) el.innerHTML = html;
    if (elFull) elFull.innerHTML = html;
  }
  function renderLeadsTable(leads) {
    // Newest Signed Up Date first (Z–A); leads not signed yet follow, newest created first.
    const rows = leads.filter(matchesSearch).sort((a, b) =>
      (b.signedUpDate || '').localeCompare(a.signedUpDate || '') || (b.createdDate || '').localeCompare(a.createdDate || ''));
    const dash = '—';
    const cpl = cplMaps();
    const platformOf = campaignPlatform();
    $('#lead-count').textContent = leads.length.toLocaleString('en-US');
    $('#range-label').textContent = rangeLabel();
    $('#leads-empty').hidden = rows.length > 0;
    const countFull = $('#lead-count-full'), rangeFull = $('#range-label-full'), emptyFull = $('#leads-empty-full');
    if (countFull) countFull.textContent = leads.length.toLocaleString('en-US');
    if (rangeFull) rangeFull.textContent = rangeLabel();
    if (emptyFull) emptyFull.hidden = rows.length > 0;
    const rowsHtml = rows.map((l) => {
      const o = l.origin || {};
      // Whether this lead is actually Walker-sourced, not just which program tab it's in — OG
      // leads inside the combined Agency bucket carry an origin object too, just with no
      // campaignId (see ogOrigin in sasooness.js), so they must still price off their own campaign.
      const partner = !!o.campaignId;
      const source = o.contactSource || (!partner && platformOf.get(l.campaign) ? platformOf.get(l.campaign) + ' ad' : '');
      const campaignName = o.campaignName || l.campaign;
      let cplHtml = dash;
      if (partner) {
        const c = cpl.walker.get(o.campaignId + '|' + l.createdDate);
        if (c) cplHtml = money(c);
      } else if (l.channel === 'OG WA') {
        const c = cpl.waDay.get(l.createdDate);
        if (c) cplHtml = money(c);
      } else if (cpl.og.get(l.campaign)) {
        cplHtml = money(cpl.og.get(l.campaign));
      }
      let daysToQualify = dash;
      if (l.signedUpDate && l.createdDate) {
        const ms = new Date(l.signedUpDate + 'T00:00:00Z') - new Date(l.createdDate + 'T00:00:00Z');
        const d = Math.round(ms / 86400000);
        if (d >= 0) daysToQualify = d.toLocaleString('en-US');
      }
      return '<tr>' +
        '<td><div class="name-cell">' + escapeHtml(l.name || '(no name)') + '</div><div class="email-cell">' + escapeHtml(l.email || l.phone || '') + (l.email && l.phone ? ' &middot; ' + escapeHtml(l.phone) : '') + '</div></td>' +
        '<td>' + escapeHtml(l.contactMethod || dash) + '</td>' +
        '<td>' + escapeHtml(l.createdDate || dash) + '' + '</td>' +
        '<td>' + stateCell(l) + '</td>' +
        '<td><span class="status-pill ' + statusClass(l.status) + '">' + escapeHtml(l.status || dash) + '</span>' + (l.subStatus ? '<div class="kpi-sub" style="margin-top:4px">' + escapeHtml(l.subStatus) + '</div>' : '') + '</td>' +
        '<td>' + escapeHtml(l.signedUpDate || dash) + '</td>' +
        '<td>' + escapeHtml(daysToQualify) + '</td>' +
        '<td>' + escapeHtml(source || dash) + '</td>' +
        '<td><div class="name-cell">' + escapeHtml(campaignName || dash) + '</div>' + (o.campaignId ? '<div class="email-cell">ID ' + escapeHtml(o.campaignId) + '</div>' : '') + '</td>' +
        '<td><div class="name-cell">' + escapeHtml(o.adName || (o.adId ? 'Ad ' + o.adId : dash)) + '</div>' + (o.adId ? '<div class="email-cell">ID ' + escapeHtml(o.adId) + '</div>' : '') + '</td>' +
        '<td class="td-num num">' + cplHtml + '</td>' +
      '</tr>';
    }).join('');
    $('#leads-body').innerHTML = rowsHtml;
    const bodyFull = $('#leads-body-full');
    if (bodyFull) bodyFull.innerHTML = rowsHtml;
  }

  // ================= where Agency / PPL leads came from, and what to deduct =================
  function renderOrigins() {
    const partner = state.filters.program === 'agency' || state.filters.program === 'ppl';
    $('#deduct-panel').hidden = !partner;
    $('#origin-panel').hidden = true;
    if (!partner) return;

    // Only leads actually sourced from Walker's shared campaign belong here — under the combined
    // Agency bucket that excludes the Main Landing Page's own leads, which were never joined to it.
    const leads = leadsFor().filter((l) => l.origin && l.origin.campaignId).slice().sort((a, b) => (b.createdDate || '').localeCompare(a.createdDate || ''));
    const dash = '—';

    $('#origin-sub').textContent = leads.length ? leads.length + ' leads' : '';
    $('#origin-empty').hidden = leads.length > 0;
    $('#origin-body').innerHTML = leads.map((l) => {
      const o = l.origin;
      return '<tr>' +
        '<td><div class="name-cell">' + escapeHtml(l.name || '(no name)') + '</div><div class="email-cell">' + escapeHtml(l.email || l.phone || '') + '</div></td>' +
        '<td>' + escapeHtml(l.createdDate || dash) + '</td>' +
        (o
          ? '<td>' + escapeHtml(o.contactSource || dash) + '</td>' +
            '<td><div class="name-cell">' + escapeHtml(o.campaignName || (o.campaignId ? 'Campaign ' + o.campaignId : dash)) + '</div>' + (o.campaignId ? '<div class="email-cell">ID ' + escapeHtml(o.campaignId) + '</div>' : '') + '</td>' +
            '<td><div class="name-cell">' + escapeHtml(o.adName || (o.adId ? 'Ad ' + o.adId : dash)) + '</div>' + (o.adId ? '<div class="email-cell">ID ' + escapeHtml(o.adId) + '</div>' : '') + '</td>'
          : '<td colspan="3" class="email-cell">Not found in Walker’s lead log</td>') +
      '</tr>';
    }).join('');

    // Walker's WA campaign and our W2 WA campaign, same dollars as the Ad Spent tile.
    const parts = adSpendBreakdown(leadsFor());
    const cents = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const sub = $('#deduct-sub');
    if (sub) {
      const full = parts.rows.filter((d) => d.full);
      const generated = full.reduce((t, d) => t + (d.walkerLeads || 0), 0);
      const sent = full.reduce((t, d) => t + (d.n || 0), 0);
      const genNote = full.length ? ' · WAGENCY ' + generated.toLocaleString('en-US') + ' generated, ' + sent.toLocaleString('en-US') + ' sent to Sasooness' : '';
      sub.textContent = parts.campaigns.length
        ? parts.campaigns.map((c) => c.campaign + ' ' + cents(c.deduct)).join(' · ') + genNote + ' · total ' + cents(parts.total)
        : 'No ad spend in this range';
    }
    const chips = $('#deduct-campaign-chips');
    if (chips) {
      const names = parts.campaigns.map((c) => c.campaign);
      if (state.deductCampaign && !names.includes(state.deductCampaign)) state.deductCampaign = '';
      const opts = [['', 'All campaigns'], ...names.map((n) => [n, n])];
      chips.innerHTML = opts.map(([key, label]) =>
        '<button type="button" class="chip' + (state.deductCampaign === key ? ' is-active' : '') + '" data-deduct-campaign="' + escapeHtml(key) + '">' + escapeHtml(label) + '</button>'
      ).join('');
    }
    const shown = state.deductCampaign ? parts.rows.filter((d) => d.campaign === state.deductCampaign) : parts.rows;
    const rowHtml = (d) => '<tr><td>' + escapeHtml(d.date) + '</td><td class="name-cell">' + escapeHtml(d.campaign) + '</td>' +
      '<td class="td-num num">' + cents(d.spend) + '</td>' +
      '<td class="td-num num">' + (d.walkerLeads || 0).toLocaleString('en-US') + '</td>' +
      '<td class="td-num num">' + (d.n || 0).toLocaleString('en-US') + '</td>' +
      '<td class="td-num num">' + (d.cpl ? cents(d.cpl) : dash) + '</td>' +
      '<td class="td-num num">' + (d.deduct ? cents(d.deduct) : dash) + '</td></tr>';
    const subtotal = (label, list) => {
      const generated = list.reduce((t, d) => t + (d.walkerLeads || 0), 0);
      const sent = list.reduce((t, d) => t + (d.n || 0), 0);
      const deduct = list.reduce((t, d) => t + d.deduct, 0);
      return '<tr class="row-total"><td colspan="2">' + escapeHtml(label) + '</td><td></td>' +
        '<td class="td-num num">' + generated.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + sent.toLocaleString('en-US') + '</td><td></td><td class="td-num num">' + cents(deduct) + '</td></tr>';
    };
    let html = shown.map(rowHtml).join('');
    if (!shown.length) html = '<tr class="row-muted"><td colspan="7">No ad spend in this range.</td></tr>';
    else if (!state.deductCampaign) {
      html += parts.campaigns.map((c) => subtotal(c.campaign, parts.rows.filter((d) => d.campaign === c.campaign))).join('');
      html += subtotal('Total', parts.rows);
    } else html += subtotal(state.deductCampaign, shown);
    $('#deduct-days-body').innerHTML = html;
  }

  // ================= leads per day (Main Landing Page + Lead Prosper AZ combined) =================
  // Respects the page's own date range like every other panel — whatever's picked at the top
  // (a week, a month, all time, a custom range) is what this table breaks down by day. A day's
  // spend is the Main Landing Page's own campaign spend that day (so it's naturally $0 for a day
  // with only Lead Prosper AZ leads) plus Sasooness's share of Walker's shared spend that day, the
  // same day-by-day deduction used below. Only days that actually have a lead get a row — over
  // "All time" that's the ~200 days with activity, not every calendar day since the contract
  // started.
  function renderDailyLeads() {
    const show = state.filters.program === 'agency';
    $('#daily-leads-panel').hidden = !show;
    if (!show) return;
    const leads = leadsFor();
    const byDay = new Map(); // date -> { og, az }
    for (const l of leads) {
      if (!l.createdDate) continue;
      const isAZ = !!(l.origin && l.origin.campaignId);
      const cur = byDay.get(l.createdDate) || { og: 0, az: 0 };
      if (isAZ) cur.az++; else cur.og++;
      byDay.set(l.createdDate, cur);
    }
    const ownSpendByDay = new Map();
    for (const r of spendFor('campaign')) ownSpendByDay.set(r.date, (ownSpendByDay.get(r.date) || 0) + r.spend);
    const azSpendByDay = new Map();
    for (const d of partnerDeduction(leads).days) azSpendByDay.set(d.date, (azSpendByDay.get(d.date) || 0) + d.deduct);

    // "All time" has no natural end to a day-by-day table, so cap it to the most recent 7 days
    // with a lead — any other picked range (a week, a month, a custom span) is already bounded by
    // that range and shows every day within it.
    let dates = [...byDay.keys()].sort((a, b) => b.localeCompare(a));
    if (state.range.key === 'all') dates = dates.slice(0, 7);
    const dash = '—';
    $('#daily-leads-body').innerHTML = dates.length ? dates.map((date) => {
      const { og, az } = byDay.get(date);
      const total = og + az;
      const spend = (ownSpendByDay.get(date) || 0) + (azSpendByDay.get(date) || 0);
      const cpl = total > 0 && spend > 0 ? spend / total : 0;
      return '<tr><td>' + escapeHtml(date) + '</td>' +
        '<td class="td-num num">' + total.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + og.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + az.toLocaleString('en-US') + '</td>' +
        '<td class="td-num num">' + (spend ? money(spend) : dash) + '</td>' +
        '<td class="td-num num">' + (cpl ? money(cpl) : dash) + '</td></tr>';
    }).join('') : '<tr class="row-muted"><td colspan="6">No leads to show for this range.</td></tr>';
  }

  // ================= top rejection reasons =================
  // Why leads were rejected, from each rejected lead's SubStatus (the sheet's reason column),
  // most common first, over whatever the page's filters currently select.
  function reasonOf(l) { return (l.subStatus || '').trim() || '(no reason given)'; }

  function renderReasons() {
    const rejected = leadsFor('reason').filter((l) => (l.status || '').toLowerCase().includes('reject'));
    const counts = new Map();
    for (const l of rejected) {
      const reason = reasonOf(l);
      counts.set(reason, (counts.get(reason) || 0) + 1);
    }
    const sel = state.filters.reason;
    const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    $('#reasons-sub').textContent = rejected.length ? rejected.length.toLocaleString('en-US') + ' rejected leads' : '';
    $('#reasons-empty').hidden = rows.length > 0;
    $('#reasons-body').innerHTML = rows.map(([reason, n]) =>
      '<tr class="is-clickable' + (sel === reason ? ' is-selected' : sel ? ' is-dim' : '') + '" data-reason="' + escapeHtml(reason) + '"><td class="name-cell">' + escapeHtml(reason) + '</td>' +
      '<td class="td-num num">' + n.toLocaleString('en-US') + '</td>' +
      '<td class="td-num num">' + pct((n / rejected.length) * 100) + '</td></tr>'
    ).join('');
  }

  // ================= replacements by invoice (PPL only) =================
  // Every invoice to date regardless of the date filter. The row matching the Replacement Rate
  // tile is highlighted; clicking a row applies that invoice's quick filter.
  function renderInvoices() {
    const panel = $('#invoices-panel');
    panel.hidden = state.filters.program !== 'ppl';
    if (panel.hidden) return;
    const picked = selectedInvoice();
    const shown = picked ? picked.invoiceNumber : null;
    const invoices = pplInvoices();
    const ranges = new Map(pplInvoiceRanges().map((r) => [r.key, r]));
    $('#invoices-sub').textContent = 'out of state + invalid phone, capped at ' + REPLACEMENT_CAP + '% of the 50 billable leads';
    $('#invoices-body').innerHTML = invoices.map((inv) => {
      const first = inv.leads.length ? inv.leads[0].createdDate : '';
      const last = inv.leads.length ? inv.leads[inv.leads.length - 1].createdDate : '';
      const cap = inv.capacity || inv.target;
      const billableTarget = inv.billableTarget != null ? inv.billableTarget : inv.target;
      const filling = inv.leads.length < cap;
      const room = cap - billableTarget;
      const billable = Math.min(inv.leads.length, billableTarget);
      const replacements = Math.max(0, inv.leads.length - billableTarget);
      const leadsSub = room > 0
        ? '<div class="panel-sub">' + billable + ' billable · ' + replacements + ' of ' + room + ' replacements</div>'
        : '';
      const sub = inv.outOfState + ' out of state · ' + inv.invalidPhone + ' invalid phone';
      const tip = (inv.excluded || []).map((e) => 'Excluded: ' + e.name + ' (' + e.createdDate + ', ' + e.reason + '). ' + e.note).join(' ');
      return '<tr class="is-clickable' + (inv.invoiceNumber === shown ? ' is-selected' : '') + '"' + (ranges.has('inv' + inv.invoiceNumber) ? ' data-invoice="inv' + inv.invoiceNumber + '"' : '') + '>' +
        '<td class="name-cell">Invoice ' + inv.invoiceNumber + (filling ? ' <span class="panel-sub">(filling)</span>' : '') + '</td>' +
        '<td>' + (first ? escapeHtml(first === last ? first : first + ' to ' + last) : '—') + '</td>' +
        '<td class="td-num"><div class="num">' + inv.leads.length + ' / ' + cap + '</div>' + leadsSub + '</td>' +
        '<td class="td-num"' + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '><div class="num">' + inv.flagged + '</div><div class="panel-sub">' + escapeHtml(sub) + '</div></td>' +
        '<td class="td-num num">' + pct(inv.rate) + '</td></tr>';
    }).join('');
  }

  function renderPack() {
    if (!window.LoudrPack) return;
    const side = state.filters.program === 'ppl' ? 'sasooness-wa' : 'sasooness-az';
    LoudrPack.render(state.billing, { side });
  }

  function formatFetchedAt(ts) {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    try { return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
    catch (err) { return d.toISOString(); }
  }
  // Empty warnings hide the banner and wipe its text. After a run of failed polls the
  // message names the tracker and, when we still have a copy, when that copy was read.
  function trackerBannerText() {
    const warnings = (state.warnings || []).map((w) => String(w || '').trim()).filter(Boolean);
    if (!warnings.length) return '';
    const extras = [];
    for (const s of state.trackerStatus || []) {
      if (!s || !s.title || (s.consecutiveFailures || 0) < 1) continue;
      if (!warnings.some((w) => w.indexOf(s.title) !== -1)) continue;
      if (!s.lastGoodAt) {
        extras.push(s.title + ': no earlier copy is available.');
        continue;
      }
      const when = formatFetchedAt(s.lastGoodAt);
      if (!when || warnings.some((w) => w.indexOf(when) !== -1)) continue;
      extras.push('Last good ' + s.title + ' data was fetched ' + when + '.');
    }
    return warnings.concat(extras).join(' ');
  }

  function render() {
    renderPack();
    const warn = $('#tracker-warning');
    if (warn) {
      const text = trackerBannerText();
      warn.textContent = text;
      warn.hidden = !text;
    }
    // Which statuses the donut shows individually (the rest fold into "Other") — computed first
    // because an "Other statuses" filter is defined in terms of it.
    syncInvoiceOptions();
    state.topStatuses = statusGroups(leadsFor('status')).slice(0, 4).map(([s]) => s);
    const leads = leadsFor();
    renderFilterBar();
    renderKpis(leads, spendFor());
    renderSpendChart();
    renderBarChart();
    renderPieChart();
    renderCampaigns();
    renderPrograms();
    renderStatusSummary();
    renderComparison();
    renderSegmentTabs();
    renderDailyLeads();
    renderOrigins();
    renderChips();
    renderReplaceChips();
    renderLeadsTable(leads);
    renderReasons();
    renderInvoices();
    applyPanelLayout();
  }

  // ---- click handling: everything clickable is wired here by data attribute ----
  document.addEventListener('click', (e) => {
    const clear = e.target.closest('[data-clear]');
    if (clear) {
      const what = clear.dataset.clear;
      if (what === 'all') { resetFilters(); clearRange(); }
      else if (what === 'range') clearRange();
      else state.filters[what] = null;
      render();
      return;
    }
    const part = e.target.closest('[data-replace-part]');
    if (part) {
      e.preventDefault();
      e.stopPropagation();
      const next = part.dataset.replacePart;
      state.filters.replaceReason = state.filters.replaceReason === next ? null : next;
      render();
      if (state.filters.replaceReason) scrollToLeads();
      return;
    }
    const tile = e.target.closest('[data-tile]');
    if (tile) {
      if (tile.dataset.tile === 'signed') toggleFilter('status', SIGNED);
      else if (tile.dataset.tile === 'replace') {
        state.filters.replaceReason = state.filters.replaceReason === 'all' ? null : 'all';
        render();
        if (state.filters.replaceReason) scrollToLeads();
      } else { resetFilters(); render(); }
      return;
    }
    const platform = e.target.closest('[data-platform]');
    if (platform) { e.stopPropagation(); toggleFilter('platform', platform.dataset.platform); return; }
    const deductChip = e.target.closest('.chip[data-deduct-campaign]');
    if (deductChip) { state.deductCampaign = deductChip.dataset.deductCampaign || ''; render(); return; }
    const chip = e.target.closest('.chip[data-status]');
    if (chip) { state.filters.status = chip.dataset.status || null; render(); return; }
    const replaceChip = e.target.closest('.chip[data-replace]');
    if (replaceChip) {
      state.filters.replaceReason = replaceChip.dataset.replace || null;
      render();
      if (state.filters.replaceReason) scrollToLeads();
      return;
    }
    const legend = e.target.closest('.legend-btn[data-status]');
    if (legend) { toggleFilter('status', legend.dataset.status); return; }
    const reasonRow = e.target.closest('tr[data-reason]');
    if (reasonRow) { toggleFilter('reason', reasonRow.dataset.reason); return; }
    const invoiceRow = e.target.closest('tr[data-invoice]');
    if (invoiceRow) { const { start, end } = computeRange(invoiceRow.dataset.invoice); setRange(invoiceRow.dataset.invoice, start, end); render(); return; }
    const campaignRow = e.target.closest('tr[data-campaign]');
    if (campaignRow) { toggleFilter('campaign', campaignRow.dataset.campaign); return; }
    const programRow = e.target.closest('tr[data-program]');
    if (programRow) { state.filters.program = programRow.dataset.program; render(); return; }
    const replaceRow = e.target.closest('tr[data-replace-row]');
    if (replaceRow) {
      toggleFilter('replaceReason', replaceRow.dataset.replaceRow);
      if (state.filters.replaceReason) scrollToLeads();
      return;
    }
    const statusRow = e.target.closest('tr[data-status-row]');
    if (statusRow) { toggleFilter('status', statusRow.dataset.statusRow); return; }
    const segment = e.target.closest('[data-segment]');
    if (segment) { state.filters.program = segment.dataset.segment; render(); return; }
  });

  // ---- date-range controls ----
  $('#quick-range').addEventListener('change', (e) => {
    const key = e.target.value;
    if (key === 'custom') { $('#range-start').focus(); return; }
    const { start, end } = computeRange(key);
    setRange(key, start, end);
    render();
  });
  function applyCustomRange() {
    const start = $('#range-start').value || null, end = $('#range-end').value || null;
    if (!start && !end) return;
    setRange('custom', start, end);
    render();
  }
  $('#range-start').addEventListener('change', applyCustomRange);
  $('#range-end').addEventListener('change', applyCustomRange);
  $('#range-clear').addEventListener('click', () => {
    resetFilters();
    clearRange();
    render();
  });

  $('#search').addEventListener('input', (e) => { state.search = e.target.value; $('#search-full').value = e.target.value; render(); });
  $('#search-full').addEventListener('input', (e) => { state.search = e.target.value; $('#search').value = e.target.value; render(); });

  function openLeadsFullscreen() {
    $('#search-full').value = state.search || '';
    $('#leads-fullscreen').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeLeadsFullscreen() {
    $('#leads-fullscreen').hidden = true;
    document.body.style.overflow = '';
  }
  $('#leads-expand-btn').addEventListener('click', openLeadsFullscreen);
  $('#leads-fullscreen-close').addEventListener('click', closeLeadsFullscreen);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#leads-fullscreen').hidden) closeLeadsFullscreen(); });
  $('#compare-select').addEventListener('change', renderComparison);
  $('#refresh-btn').addEventListener('click', () => {
    $('#refresh-btn').classList.add('is-spinning');
    fetchData().finally(() => setTimeout(() => $('#refresh-btn').classList.remove('is-spinning'), 400));
  });

  // ================= KPI layout customization (Mark-only; saved order applies to everyone) =====
  async function fetchMe() {
    try { const r = await fetch('/api/me', { cache: 'no-store' }); state.me = r.ok ? await r.json() : null; } catch (err) { state.me = null; }
  }
  function emptyTileLayout() { return { order: [], hidden: {}, titles: {} }; }
  async function fetchLayout(program) {
    try {
      const r = await fetch('/api/layout?board=sasooness&program=' + program, { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      const v = d && d.order;
      // Older saves stored a bare array (order only) — treat that as just the order field.
      state.layout[program] = renameLegacyTile(Array.isArray(v) ? { order: v, hidden: {}, titles: {} } : (v || null));
    } catch (err) { state.layout[program] = null; }
  }

  $('#layout-edit-btn').addEventListener('click', () => {
    state.editingLayout = true;
    state.editProgram = state.filters.program;
    state.dragTileLayout = null;
    render();
  });
  $('#layout-cancel-btn').addEventListener('click', () => {
    state.editingLayout = false;
    state.editProgram = null;
    state.dragTileLayout = null;
    render();
  });
  $('#layout-save-btn').addEventListener('click', async () => {
    const program = state.editProgram;
    const payload = state.dragTileLayout;
    try {
      const r = await fetch('/api/layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board: 'sasooness', program, order: payload }),
      });
      if (!r.ok) throw new Error('save failed');
      state.layout[program] = payload;
      state.editingLayout = false;
      state.editProgram = null;
      state.dragTileLayout = null;
      render();
    } catch (err) {
      alert('Could not save the layout — try again.');
    }
  });

  document.addEventListener('click', (e) => {
    const hideBtn = e.target.closest('[data-hide-tile]');
    if (!hideBtn || !state.dragTileLayout) return;
    e.stopPropagation();
    const label = hideBtn.dataset.hideTile;
    state.dragTileLayout.hidden[label] = !state.dragTileLayout.hidden[label];
    render();
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-tile-field]');
    if (!el || !state.dragTileLayout) return;
    const label = el.dataset.tileLabel;
    if (!state.dragTileLayout.titles[label]) state.dragTileLayout.titles[label] = {};
    state.dragTileLayout.titles[label][el.dataset.tileField] = el.textContent;
  });

  // Native HTML5 drag-and-drop over whichever tile is currently under the pointer; reorders
  // state.dragTileLayout.order and re-renders on drop, same working-copy-then-save pattern as
  // every other filter on this page.
  let dragSrcLabel = null;
  document.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.kpi[data-drag-label]');
    if (!el) return;
    dragSrcLabel = el.dataset.dragLabel;
    e.dataTransfer.effectAllowed = 'move';
    el.classList.add('is-dragging');
  });
  document.addEventListener('dragend', (e) => {
    const el = e.target.closest('.kpi[data-drag-label]');
    if (el) el.classList.remove('is-dragging');
  });
  document.addEventListener('dragover', (e) => {
    if (!dragSrcLabel || !e.target.closest('.kpi[data-drag-label]')) return;
    e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    const el = e.target.closest('.kpi[data-drag-label]');
    if (!el || !dragSrcLabel || !state.dragTileLayout) return;
    e.preventDefault();
    const targetLabel = el.dataset.dragLabel;
    if (targetLabel !== dragSrcLabel) {
      const order = state.dragTileLayout.order.slice();
      const from = order.indexOf(dragSrcLabel);
      const to = order.indexOf(targetLabel);
      if (from !== -1 && to !== -1) {
        order.splice(from, 1);
        order.splice(to, 0, dragSrcLabel);
        state.dragTileLayout.order = order;
      }
    }
    dragSrcLabel = null;
    render();
  });

  // ================= whole-panel customization: fetch, buttons, drag, hide toggle =============
  async function fetchPanelLayout() {
    try {
      const r = await fetch('/api/layout?board=sasooness&program=panels', { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      state.panelLayout = (d && d.order) || emptyPanelLayout();
    } catch (err) { state.panelLayout = emptyPanelLayout(); }
  }

  $('#panel-edit-btn').addEventListener('click', () => {
    state.editingPanels = true;
    // Deep-enough copy to edit freely without touching the saved version until Save is clicked.
    const saved = state.panelLayout || emptyPanelLayout();
    state.dragPanelLayout = {
      order: saved.order ? saved.order.slice() : [],
      hidden: Object.assign({}, saved.hidden),
      titles: JSON.parse(JSON.stringify(saved.titles || {})),
    };
    render();
  });
  $('#panel-cancel-btn').addEventListener('click', () => {
    state.editingPanels = false;
    state.dragPanelLayout = null;
    render();
  });
  $('#panel-save-btn').addEventListener('click', async () => {
    // The drag code below keeps dragPanelLayout.order updated only for panels actually dragged;
    // fill in the rest from current DOM order so nothing dropped out of the saved order.
    const order = PANEL_BLOCKS.map((b) => $(b.el)).filter(Boolean)
      .sort((a, c) => (a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((el) => PANEL_BLOCKS.find((b) => $(b.el) === el).id);
    const payload = { order, hidden: state.dragPanelLayout.hidden, titles: state.dragPanelLayout.titles };
    try {
      const r = await fetch('/api/layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board: 'sasooness', program: 'panels', order: payload }),
      });
      if (!r.ok) throw new Error('save failed');
      state.panelLayout = payload;
      state.editingPanels = false;
      state.dragPanelLayout = null;
      render();
    } catch (err) {
      alert('Could not save the panel layout — try again.');
    }
  });

  document.addEventListener('click', (e) => {
    const hideBtn = e.target.closest('[data-hide-panel]');
    if (!hideBtn || !state.dragPanelLayout) return;
    const id = hideBtn.dataset.hidePanel;
    state.dragPanelLayout.hidden[id] = !state.dragPanelLayout.hidden[id];
    render();
  });

  let dragSrcPanel = null;
  document.addEventListener('dragstart', (e) => {
    const bar = e.target.closest('.panel-edit-bar[data-drag-panel]');
    if (!bar) return;
    dragSrcPanel = bar.dataset.dragPanel;
    e.dataTransfer.effectAllowed = 'move';
    bar.closest('.panel,.chart-row').classList.add('is-dragging');
  });
  document.addEventListener('dragend', (e) => {
    const bar = e.target.closest('.panel-edit-bar[data-drag-panel]');
    if (bar) bar.closest('.panel,.chart-row').classList.remove('is-dragging');
  });
  document.addEventListener('dragover', (e) => {
    if (!dragSrcPanel || !e.target.closest('.panel-edit-bar[data-drag-panel]')) return;
    e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    const bar = e.target.closest('.panel-edit-bar[data-drag-panel]');
    if (!bar || !dragSrcPanel || !state.dragPanelLayout) return;
    e.preventDefault();
    const targetId = bar.dataset.dragPanel;
    if (targetId !== dragSrcPanel) {
      // Seed the working order from current visual order first, so dragging always starts from
      // what's on screen rather than a stale/empty saved order.
      const visible = PANEL_BLOCKS.map((b) => ({ id: b.id, el: $(b.el) })).filter((x) => x.el)
        .sort((a, c) => (a.el.compareDocumentPosition(c.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
        .map((x) => x.id);
      const order = state.dragPanelLayout.order && state.dragPanelLayout.order.length ? state.dragPanelLayout.order.slice() : visible;
      const from = order.indexOf(dragSrcPanel);
      const to = order.indexOf(targetId);
      if (from !== -1 && to !== -1) {
        order.splice(from, 1);
        order.splice(to, 0, dragSrcPanel);
        state.dragPanelLayout.order = order;
      }
    }
    dragSrcPanel = null;
    render();
  });

  // Opens on all time, with no date filter.
  buildQuickRangeOptions(2026, 1);
  setRange('all', null, null);
  fetchData();
  setInterval(fetchData, 30000);
  fetchMe().then(render);
  Promise.all([fetchLayout('agency'), fetchLayout('ppl'), fetchPanelLayout()]).then(render);
})();
