// Which Sasooness lead is PPL (Washington) vs Agency (Arizona).
//
// Every lead on the Lead Prosper WA or OG WA intake is PPL, for the lead count and for
// signed cases, no matter what State or Case Location says. That is the whole of those two
// tabs (66 + 43). Rowland Hazard Keith is CA/CA and still PPL, because he is on the
// Lead Prosper WA tab.
//
// LS045 is the Washington marketing source. A lead with that source and no WA intake
// channel is also PPL when the case is in Washington: Christopher Noel Kycek (misrouted
// onto the OG tab), Patrick Taylor Lee (same email as Angela Baxley, different phone, so
// he never took her intake channel; case location WA), Cloud George Joseph Duran (CRM
// only, WA/WA), and Robert M Plank (CRM only, WA/WA). A non-WA case location, or State=CA
// with a blank case location, stays Agency — that blank is the CRM default, and it is how
// the California test rows are filed. State = WA is not enough on its own for an LS004 OG
// lead (Raynold Maloney, Oswald George, Howard Smith).
//
// The dashboard page calls SasoonessProgram.programOf. Node (the sheet sync, the client
// view, and the LS045 channel fill) requires this file.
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
    // The WA intake tabs are the program. Location never moves one of these leads out.
    if (lead.channel === 'Lead Prosper WA' || lead.channel === 'OG WA') return 'ppl';
    if (place(lead.marketingSource) !== 'LS045') return 'agency';
    // No WA intake. LS045 counts when State or Case Location is Washington.
    // Case location in another state does not. State=CA with a blank case location
    // is the CRM default (test rows and California rejects), not a WA case.
    if (isNonWaState(lead.caseLocation)) return 'agency';
    if (isWaPlace(lead.state) || isWaPlace(lead.caseLocation)) return 'ppl';
    return 'agency';
  }
  return { programOf };
});
