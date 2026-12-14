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
    },
  };
});
