// Which Sasooness lead is PPL (Washington) vs Agency (Arizona).
//
// Leads and signed cases use different rules. The lead count is the two WA intake tabs and
// nothing else: channel Lead Prosper WA or OG WA (66 + 43 = 109). Location never removes
// one of those, so Rowland Hazard Keith (CA/CA on Lead Prosper WA) is a WA lead.
//
// Signed cases are that same channel, plus an LS045 lead whose case is in Washington and
// who never landed on a WA intake tab. Those CRM-only LS045 rows are WA signed cases.
// They are not Agency leads and they are not billed WA intake leads. State=CA with a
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
  function programOfLead(l) {
    const lead = l || {};
    if (isWaChannel(lead)) return 'ppl';
    // A CRM-only LS045 Washington case is a WA signed case. It is not an Agency
    // lead, and it is not one of the billed WA intake leads.
    if (isLs045WaCase(lead)) return 'wa-crm';
    return 'agency';
  }
  function programOfSigned(l) {
    const lead = l || {};
    if (isWaChannel(lead) || isLs045WaCase(lead)) return 'ppl';
    return 'agency';
  }
  return { programOfLead, programOfSigned };
});
