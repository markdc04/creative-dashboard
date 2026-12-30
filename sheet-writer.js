// Shared helper for writing a dashboard's live numbers out to a Google Sheet ("View in
// Spreadsheet" button) — separate from the various *.js data modules, which only ever read.
// Uses its own write-scoped OAuth credential (OAUTH_WRITE_CLIENT_ID/SECRET/REFRESH_TOKEN — a
// different refresh token than OAUTH_REFRESH_TOKEN, minted with the `spreadsheets` write scope,
// not just spreadsheets.readonly) so a bug here can never touch the read-only credential every
// other dashboard depends on.
const https = require('https');

let cachedAccessToken = null;
let cachedAccessTokenExpiry = 0;

function getWriteAccessToken() {
  if (cachedAccessToken && Date.now() < cachedAccessTokenExpiry - 60000) {
    return Promise.resolve(cachedAccessToken);
  }
  const body = new URLSearchParams({
    client_id: process.env.OAUTH_WRITE_CLIENT_ID,
    client_secret: process.env.OAUTH_WRITE_CLIENT_SECRET,
    refresh_token: process.env.OAUTH_WRITE_REFRESH_TOKEN,
    grant_type: 'refresh_token',
  }).toString();
  return new Promise((resolve, reject) => {
    const req = https.request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!json.access_token) return reject(new Error('write token refresh failed: ' + JSON.stringify(json)));
          cachedAccessToken = json.access_token;
          cachedAccessTokenExpiry = Date.now() + (json.expires_in || 3600) * 1000;
          resolve(cachedAccessToken);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('write token request timed out')));
    req.end(body);
  });
}

function sheetsRequest(method, path, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = https.request(`https://sheets.googleapis.com${path}`, {
      method,
      headers: Object.assign(
        { Authorization: `Bearer ${token}` },
        payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}
      ),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 300) return reject(new Error(`sheets API ${method} ${path} -> ${res.statusCode}: ${text}`));
        try { resolve(text ? JSON.parse(text) : {}); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('sheets write request timed out')));
    if (payload) req.write(payload);
    req.end();
  });
}

const SHEET_MAX_ROW = 10000;
const SHEET_MAX_COL = 'ZZ';

function quoteTitle(sheetTitle) {
  return `'${String(sheetTitle == null ? '' : sheetTitle).replace(/'/g, "''")}'`;
}

function columnName(index) {
  let n = index;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

// Write the new grid first, then clear only the surplus rows under it (and surplus columns
// to the right). Clearing A1:ZZ before the write left IMPORTRANGE reading an empty tab whenever
// a poll overlapped the gap, or whenever the write never arrived.
function sheetWriteSteps(sheetTitle, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [];
  const title = quoteTitle(sheetTitle);
  const width = list.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 1);
  const steps = [{ op: 'write', range: `${title}!A1` }];
  if (list.length < SHEET_MAX_ROW) {
    steps.push({ op: 'clear', range: `${title}!A${list.length + 1}:${SHEET_MAX_COL}${SHEET_MAX_ROW}` });
  }
  if (width < 702) {
    steps.push({ op: 'clear', range: `${title}!${columnName(width + 1)}1:${SHEET_MAX_COL}${list.length}` });
  }
  return steps;
}

function paddedRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const width = list.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 1);
  return list.map((row) => {
    const src = Array.isArray(row) ? row.slice() : [];
    while (src.length < width) src.push('');
    return src;
  });
}

async function writeSheetTab(spreadsheetId, sheetTitle, rows) {
  const steps = sheetWriteSteps(sheetTitle, rows);
  if (!steps.length) return;
  const token = await getWriteAccessToken();
  const values = paddedRows(rows);
  for (const step of steps) {
    if (step.op === 'write') {
      await sheetsRequest(
        'PUT',
        `/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(step.range)}?valueInputOption=USER_ENTERED`,
        token,
        { values }
      );
    } else {
      await sheetsRequest('POST', `/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(step.range)}:clear`, token);
    }
  }
}

// A raw batchUpdate call (requests array per the Sheets API's Request schema) for anything
// writeSheetTab can't do — adding/positioning an embedded chart, setting a basic filter, resizing
// columns, etc.
async function batchUpdate(spreadsheetId, requests) {
  if (!requests.length) return;
  const token = await getWriteAccessToken();
  return sheetsRequest('POST', `/v4/spreadsheets/${spreadsheetId}:batchUpdate`, token, { requests });
}

// Adds (or replaces, if chartId is given) an embedded line chart reading from a tab's own data —
// sheetId is the tab's numeric sheet ID (not its title), rowCount/colCount describe the data
// range including its header row. leftSeriesCols/rightSeriesCols are 0-based column indexes (col
// 0 is the X-axis labels) assigned to the left/right Y-axis, so count metrics and dollar metrics
// can share one chart at very different scales.
async function upsertLineChart(spreadsheetId, { sheetId, chartId, title, rowCount, startCol, leftSeriesCols, rightSeriesCols, anchorRow = 0, anchorCol = 10 }) {
  const domain = { domain: { sourceRange: { sources: [{ sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: startCol, endColumnIndex: startCol + 1 }] } } };
  const seriesFor = (cols, axis) => cols.map((col) => ({
    series: { sourceRange: { sources: [{ sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: col, endColumnIndex: col + 1 }] } },
    targetAxis: axis,
  }));
  const chartSpec = {
    title,
    basicChart: {
      chartType: 'LINE',
      legendPosition: 'BOTTOM_LEGEND',
      axis: [{ position: 'BOTTOM_AXIS' }, { position: 'LEFT_AXIS' }, { position: 'RIGHT_AXIS' }],
      domains: [domain],
      series: [...seriesFor(leftSeriesCols, 'LEFT_AXIS'), ...seriesFor(rightSeriesCols, 'RIGHT_AXIS')],
      headerCount: 1,
    },
  };
  const position = { overlayPosition: { anchorCell: { sheetId, rowIndex: anchorRow, columnIndex: anchorCol }, widthPixels: 760, heightPixels: 360 } };
  const request = chartId
    ? { updateChartSpec: { chartId, spec: chartSpec } }
    : { addChart: { chart: { spec: chartSpec, position } } };
  return batchUpdate(spreadsheetId, [request]);
}

// A plain header-row filter (Data > Create a filter equivalent) over a tab's full written range,
// so a column's own dropdown arrow lets a viewer filter/sort it directly in Sheets.
async function setBasicFilter(spreadsheetId, sheetId, rowCount, colCount) {
  return batchUpdate(spreadsheetId, [{
    setBasicFilter: { filter: { range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: colCount } } },
  }]);
}

// Bolds specific data rows (0-based, not counting the header) across a tab's full written
// width, out of `totalDataRows` total. Rows are re-sorted and the row count changes on every
// sync, so a row bolded last time can easily be a different, non-matching lead this time —
// always un-bolds the whole data range first (`values:clear` only clears cell contents, never
// formatting, so skipping this would let stale bold stick to the wrong rows) and only then
// bolds the current matches, in that order within one batch so the reset can never race a
// later sync's own bolding.
async function boldRows(spreadsheetId, sheetId, rowIndices, totalDataRows, colCount) {
  const resetRequest = {
    repeatCell: {
      range: { sheetId, startRowIndex: 1, endRowIndex: totalDataRows + 1, startColumnIndex: 0, endColumnIndex: colCount },
      cell: { userEnteredFormat: { textFormat: { bold: false } } },
      fields: 'userEnteredFormat.textFormat.bold',
    },
  };
  if (!rowIndices.length) return batchUpdate(spreadsheetId, [resetRequest]);
  const sorted = [...rowIndices].sort((a, b) => a - b);
  const ranges = [];
  let start = sorted[0], prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) { prev = cur; continue; }
    ranges.push([start, prev]);
    start = cur; prev = cur;
  }
  const boldRequests = ranges.map(([from, to]) => ({
    repeatCell: {
      range: { sheetId, startRowIndex: from + 1, endRowIndex: to + 2, startColumnIndex: 0, endColumnIndex: colCount },
      cell: { userEnteredFormat: { textFormat: { bold: true } } },
      fields: 'userEnteredFormat.textFormat.bold',
    },
  }));
  return batchUpdate(spreadsheetId, [resetRequest, ...boldRequests]);
}

// Reads a spreadsheet's structure (tabs, charts, conditional formats, bandings) — `fields` picks
// what comes back so a call stays small.
async function getSpreadsheet(spreadsheetId, fields) {
  const token = await getWriteAccessToken();
  return sheetsRequest('GET', `/v4/spreadsheets/${spreadsheetId}?fields=${encodeURIComponent(fields)}`, token);
}

module.exports = { writeSheetTab, sheetWriteSteps, batchUpdate, upsertLineChart, setBasicFilter, boldRows, getSpreadsheet };
