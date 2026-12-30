// Shared Walker PPL delivery log for Bryan and Ruy.
//
// The original workbook (1gjJLZH8O_xZ7AlIX0UXWMazZxF-qsk8aK-yYvwm_hJw, tab
// "Walker PPL", gid 1067474187) returns 403 for the dashboard OAuth account
// and 401 on the public export. "Walker QMVA Analysis" already holds a live
// IMPORTRANGE mirror: tab "Walker NW Leads Import" (gid 948320983), columns
// A:X of that same log, with blank / IMPORT / repeated header rows filtered.
//
// One fetch is shared across Bryan and Ruy in the same poll cycle so the
// ~20k-row tab is not downloaded and parsed twice. An IMPORTRANGE error
// (#REF!, Loading...) or an empty result is a failed read, never zero leads.
const { csvUrl, fetchText, parseCSV } = require('./csv-utils');

const ORIGINAL_DOC_ID = '1gjJLZH8O_xZ7AlIX0UXWMazZxF-qsk8aK-yYvwm_hJw';
const ORIGINAL_GID = '1067474187';
const MIRROR_DOC_ID = '17o1K0HjIv2VK3IhjqIMnw74hPwU8iPZ7WCwlMcQF8nc';
const MIRROR_GID = '948320983';
const MIRROR_TAB = 'Walker NW Leads Import';
const MIN_ROWS = 1000;
const CACHE_MS = 90 * 1000;

let cache = { at: 0, csv: null, rows: null };
let inflight = null;
let reader = readLog;

function importRangeBroken(csv) {
  const text = String(csv || '');
  if (!text.trim()) return 'empty result';
  const head = text.slice(0, 8000);
  if (/#REF!/i.test(head)) return 'IMPORTRANGE #REF!';
  if (/Loading\.\.\./i.test(head)) return 'IMPORTRANGE still loading';
  if (/#N\/A|#ERROR!|#VALUE!/i.test(head) && !/\bDate\b/i.test(head)) return 'IMPORTRANGE error';
  return '';
}

function usableRows(csv) {
  const broken = importRangeBroken(csv);
  if (broken) throw new Error('Walker PPL log ' + broken);
  const rows = parseCSV(csv);
  if (rows.length < MIN_ROWS) throw new Error('Walker PPL log looks broken (' + rows.length + ' rows)');
  const headers = Object.keys(rows[0] || {});
  if (!headers.includes('Date') || !headers.includes('Name')) {
    throw new Error('Walker PPL log is missing Date or Name');
  }
  return rows;
}

async function readLog(docId, gid, label) {
  const csv = await fetchText(csvUrl(gid, docId));
  const rows = usableRows(csv);
  return { csv, rows, source: label };
}

async function loadFresh() {
  let mirrorErr = null;
  try {
    return await reader(MIRROR_DOC_ID, MIRROR_GID, 'mirror');
  } catch (err) {
    mirrorErr = err;
    console.warn(`[${new Date().toISOString()}] Walker PPL mirror read failed (${err.message}) — trying the original log`);
  }
  try {
    return await reader(ORIGINAL_DOC_ID, ORIGINAL_GID, 'original');
  } catch (err) {
    const combined = new Error('Walker PPL log unreadable (mirror: ' + (mirrorErr && mirrorErr.message) + '; original: ' + err.message + ')');
    combined.cause = err;
    throw combined;
  }
}

async function fetchWalkerPplLog() {
  if (cache.rows && Date.now() - cache.at < CACHE_MS) return cache;
  if (inflight) return inflight;
  inflight = loadFresh().then((got) => {
    cache = { at: Date.now(), csv: got.csv, rows: got.rows, source: got.source };
    return cache;
  }).finally(() => { inflight = null; });
  return inflight;
}

function resetForTests() {
  cache = { at: 0, csv: null, rows: null };
  inflight = null;
  reader = readLog;
}

function setReaderForTests(fn) {
  reader = fn || readLog;
}

module.exports = {
  ORIGINAL_DOC_ID, ORIGINAL_GID, MIRROR_DOC_ID, MIRROR_GID, MIRROR_TAB, MIN_ROWS, CACHE_MS,
  importRangeBroken, usableRows, fetchWalkerPplLog, resetForTests, setReaderForTests,
};
