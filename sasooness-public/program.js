// Which Sasooness lead is PPL (Washington) vs Agency (Arizona).
//
// Leads and signed cases use different rules. The lead count is the two WA intake tabs and
// nothing else: channel Lead Prosper WA or OG WA (66 + 43 = 109). Location never removes
// one of those, so Rowland Hazard Keith (CA/CA on Lead Prosper WA) is a WA lead.
//
// Signed cases are that same channel, plus an LS045 lead whose case is in Washington and
// who never landed on a WA intake tab. CRM-only LS045 rows (no intake channel at all)
// are not Agency leads and they are not billed WA intake leads. State=CA with a
// blank case location is the CRM default, not a WA case.
// State = WA is not enough on its own for an LS004 OG lead (Raynold Maloney, Oswald George,
// Howard Smith).
//
// The dashboard calls both functions. Node (the sheet sync and the client view) requires
// this file. CRM-only LS045 leads are not given an OG WA channel: that channel means the
// intake tab, which is what the lead count is.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SasoonessProgram = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function place(v) { return String(v || '').trim().toUpperCase(); }
  function isWaPlace(v) {
    const s = place(v);
    return s === 'WA' || s === 'WASHINGTON';
  }
  // A two-letter state code other than WA. Free text in the case-location column
  // ("Outside our jurisdictions") does not match.
  function isNonWaState(v) {
    const s = place(v);
    return /^[A-Z]{2}$/.test(s) && s !== 'WA';
  }
  function isWaChannel(l) {
    return l.channel === 'Lead Prosper WA' || l.channel === 'OG WA';
  }
  // LS045 with no WA intake channel, and the case is in Washington.
  function isLs045WaCase(l) {
    if (place(l.marketingSource) !== 'LS045') return false;
    if (isNonWaState(l.caseLocation)) return false;
    return isWaPlace(l.state) || isWaPlace(l.caseLocation);
  }
  // Campaign or contact source that names Washington. "AZ" sources do not match.
  // A WA intake channel is checked first, so this only keeps a clearly WA-tagged
  // row out of the Arizona lead count. WA intake counting is unchanged.
  function isClearlyWaTagged(l) {
    const lead = l || {};
    const origin = lead.origin || {};
    const bits = [
      lead.contactSource, lead.campaign, lead.campaignName, lead.utmCampaign,
      origin.contactSource, origin.campaignName,
    ];
    return bits.some((v) => /\bWA\b/i.test(String(v || '')));
  }
  function programOfLead(l) {
    const lead = l || {};
    if (isWaChannel(lead)) return 'ppl';
    // Every LS045 row with no intake channel comes from the WA tracker. Those
    // rows are not Agency leads and they are not billed WA intake leads, whether
    // or not the case location says WA. A person who already arrived on an AZ
    // intake tab has that channel and stays an Agency lead.
    if (place(lead.marketingSource) === 'LS045' && !lead.channel) return 'wa-crm';
    // Invoice 3 and later only. Earlier Arizona invoices keep a WA-tagged row.
    if (lead.createdDate >= '2026-12-15' && isClearlyWaTagged(lead)) return 'wa-tagged';
    return 'agency';
  }
  function programOfSigned(l) {
    const lead = l || {};
    if (isWaChannel(lead) || isLs045WaCase(lead)) return 'ppl';
    return 'agency';
  }
  return { programOfLead, programOfSigned, isClearlyWaTagged };
});
