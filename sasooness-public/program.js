// Which Sasooness lead is PPL (Washington) vs Agency (Arizona).
//
// PPL when the lead came in on the Lead Prosper WA or OG WA intake, OR its CRM marketing
// source is LS045 (the WA source). That second path is what catches the leads the intake
// tabs miss or misfile: Patrick Taylor Lee (same email as Angela Baxley, different phone, so
// the two rows stay separate and his has no intake channel), Christopher Noel Kycek (the
// W2 WA landing page dropped him on the OG tab 11/7–11/12), and Cloud George Joseph Duran
// (CRM only, no intake row).
//
// A lead that qualifies that way still is not a WA case when its case location is a state
// other than Washington. Rowland Hazard Keith is LS045 on the Lead Prosper WA intake with
// State/Case Location CA/CA, so he stays in Agency. State by itself is not the test: this
// CRM defaults State to CA, including on real WA intakes whose case location is blank or
// WA, and "State = WA" alone would also pull in three LS004 OG rejects (Raynold Maloney,
// Oswald George, Howard Smith). "Outside our jurisdictions" shares the case-location column
// but is a rejection note, not a state, so it does not move a WA-intake lead to Agency.
//
// The dashboard page inlines nothing of its own — app.js calls SasoonessProgram.programOf.
// Node (the sheet sync, the client view, and the LS045 channel fill) requires this file.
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
  function programOf(l) {
    const lead = l || {};
    const channelWa = lead.channel === 'Lead Prosper WA' || lead.channel === 'OG WA';
    const sourceWa = place(lead.marketingSource) === 'LS045';
    if (channelWa) return isNonWaState(lead.caseLocation) ? 'agency' : 'ppl';
    if (!sourceWa) return 'agency';
    // No WA intake. LS045 still counts when the case is in Washington. A non-WA state
    // with no WA case location is the only location on the row (CRM-only California
    // rejects and test leads), so those stay Agency. A blank location keeps the source.
    if (isNonWaState(lead.caseLocation)) return 'agency';
    if (isWaPlace(lead.state) || isWaPlace(lead.caseLocation)) return 'ppl';
    if (isNonWaState(lead.state)) return 'agency';
    return 'ppl';
  }
  return { programOf };
});
