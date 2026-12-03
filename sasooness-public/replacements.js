// Leads Sasooness did not approve as replacements. Match on email or name.
// A matched lead is left out of the To Replace total, the lead-table filter, and the
// replacement rate. Change this list to name a different lead.
//
// Invoice 1 flagged 8 leads and the approved count is 7. Checked 2026-12-03: Lead Tracker
// (no approval column), the intake tabs (Reason for Rejection only), the weekly report's
// Feedback and OG WA tabs, the sheet comments, and the daily PPL tracker. None of them
// name the unapproved lead. The replacement ledger in the Dec 1 SOP is not in this Drive.
// Rule until that lead is named here: the latest-dated flagged lead on invoice 1.
const EXCLUDED_REPLACEMENTS = [
  {
    name: 'Molly Christopher',
    email: 'rlvermillion.rv@gmail.com',
    note: 'Latest flagged lead on invoice 1 (2026-11-08, No Valid Phone/Email). The sheets do not mark which of the 8 was left unapproved.',
  },
];

function exclusionOf(lead) {
  const name = String((lead && lead.name) || '').trim().toLowerCase();
  const email = String((lead && lead.email) || '').trim().toLowerCase();
  return EXCLUDED_REPLACEMENTS.find((row) => {
    const rowEmail = String(row.email || '').trim().toLowerCase();
    const rowName = String(row.name || '').trim().toLowerCase();
    if (rowEmail && email && email === rowEmail) return true;
    if (rowName && name && name === rowName) return true;
    return false;
  }) || null;
}

const api = { EXCLUDED_REPLACEMENTS, exclusionOf };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.SasoonessReplacements = api;
