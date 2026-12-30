// Authenticated Sheets reads: CSV shape, gid/name lookup, batching, htmlview,
// status colors, and fetchText routing. Uses mocked API responses — no live
// Google calls. Run: node sheets-read-check.js
const assert = require('assert');
const sheetsRead = require('./sheets-read');
const { fetchText, parseCSV, parseCSVRows, csvUrl } = require('./csv-utils');
const { readColumnColors } = require('./xlsx-lite');

const DOC = '1syy62rEp85sIQoM8D69C7btrs1TsXV_NeOb8QkUWJd8';
const OTHER = '1vKenNfW_B8c_438CeF7LukFPNqzPjflJTFo9zB_3Knw';

function jsonRes(status, obj) {
  return { status, headers: {}, body: Buffer.from(JSON.stringify(obj)) };
}

function mockTransport(state) {
  return async (req) => {
    state.calls.push({ method: req.method || 'GET', url: req.url });
    if (String(req.url).includes('oauth2.googleapis.com/token')) {
      state.tokenCalls += 1;
      return jsonRes(200, { access_token: 'tok-' + state.tokenCalls, expires_in: 3600 });
    }
    if (String(req.url).includes('/values:batchGet')) {
      state.batchCalls += 1;
      const u = new URL(req.url);
      const ranges = u.searchParams.getAll('ranges');
      const valueRanges = ranges.map((range) => {
        const title = range.replace(/^'|'$/g, '').replace(/''/g, "'");
        return { range, values: state.values[title] || [] };
      });
      return jsonRes(200, { valueRanges });
    }
    if (String(req.url).includes('includeGridData=true')) {
      state.gridCalls += 1;
      return jsonRes(200, state.grid);
    }
    if (String(req.url).includes('/spreadsheets/')) {
      state.metaCalls += 1;
      const id = (/spreadsheets\/([^/?]+)/.exec(req.url) || [])[1];
      return jsonRes(200, { sheets: (state.meta[id] || []).map((s) => ({ properties: s })) });
    }
    throw new Error('unexpected mock URL ' + req.url);
  };
}

function withOauth(fn) {
  const prev = {
    id: process.env.OAUTH_CLIENT_ID,
    secret: process.env.OAUTH_CLIENT_SECRET,
    refresh: process.env.OAUTH_REFRESH_TOKEN,
  };
  process.env.OAUTH_CLIENT_ID = 'client';
  process.env.OAUTH_CLIENT_SECRET = 'secret';
  process.env.OAUTH_REFRESH_TOKEN = 'refresh';
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev.id == null) delete process.env.OAUTH_CLIENT_ID; else process.env.OAUTH_CLIENT_ID = prev.id;
      if (prev.secret == null) delete process.env.OAUTH_CLIENT_SECRET; else process.env.OAUTH_CLIENT_SECRET = prev.secret;
      if (prev.refresh == null) delete process.env.OAUTH_REFRESH_TOKEN; else process.env.OAUTH_REFRESH_TOKEN = prev.refresh;
      sheetsRead.resetForTests();
    });
}

assert.deepStrictEqual(
  sheetsRead.parseSheetUrl(csvUrl('0', DOC)),
  { docId: DOC, kind: 'csv', gid: '0' }
);
assert.deepStrictEqual(
  sheetsRead.parseSheetUrl('https://docs.google.com/spreadsheets/d/' + OTHER + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent('Sasoones AZ')),
  { docId: OTHER, kind: 'gviz', sheetName: 'Sasoones AZ' }
);
assert.deepStrictEqual(
  sheetsRead.parseSheetUrl('https://docs.google.com/spreadsheets/d/' + DOC + '/export?format=xlsx'),
  { docId: DOC, kind: 'xlsx' }
);
assert.deepStrictEqual(
  sheetsRead.parseSheetUrl('https://docs.google.com/spreadsheets/d/' + DOC + '/htmlview'),
  { docId: DOC, kind: 'htmlview' }
);
assert.strictEqual(sheetsRead.parseSheetUrl('https://www.youtube.com/watch?v=abc'), null);

assert.strictEqual(
  sheetsRead.valuesToCsv([
    ['Date', 'Name', 'Note'],
    ['12/29/2026', 'Ada, Lovelace', 'said "hi"'],
    [],
    ['12/30/2026', 'Alan', ''],
  ]),
  'Date,Name,Note\n12/29/2026,"Ada, Lovelace","said ""hi"""\n\n12/30/2026,Alan,'
);

const parsed = parseCSV(sheetsRead.valuesToCsv([
  ['Date', 'Name'],
  ['12/29/2026', 'Ada, Lovelace'],
  ['', ''],
  ['12/30/2026', 'Alan'],
]));
assert.strictEqual(parsed.length, 2);
assert.strictEqual(parsed[0].Name, 'Ada, Lovelace');
assert.strictEqual(parseCSVRows(sheetsRead.valuesToCsv([['H'], [], ['x']])).length, 3, 'blank rows stay in the CSV');

const html = sheetsRead.htmlviewFromSheets([
  { sheetId: '972045308', title: 'Pack 01 - Dec26' },
  { sheetId: '1', title: 'Quote "tab"' },
]);
const tabs = [];
const re = /items\.push\(\{name: "((?:\\.|[^"\\])*)", pageUrl:[^}]*gid=(\d+)/g;
let m;
while ((m = re.exec(html))) tabs.push({ gid: m[2], name: m[1].replace(/\\"/g, '"') });
assert.deepStrictEqual(tabs, [
  { gid: '972045308', name: 'Pack 01 - Dec26' },
  { gid: '1', name: 'Quote "tab"' },
]);

(async () => {
  await withOauth(async () => {
    const state = {
      calls: [], tokenCalls: 0, metaCalls: 0, batchCalls: 0, gridCalls: 0,
      meta: {
        [DOC]: [
          { sheetId: 0, title: 'OG', index: 0 },
          { sheetId: 171826738, title: 'OG WA', index: 1 },
          { sheetId: 541453763, title: 'Lead Prosper WA', index: 2 },
        ],
        [OTHER]: [
          { sheetId: 11, title: 'Walker agency ppl 6 states', index: 0 },
          { sheetId: 12, title: 'Sasoones AZ', index: 1 },
          { sheetId: 13, title: 'Sasoones WA', index: 2 },
        ],
      },
      values: {
        OG: [['Date', 'Name', 'Spend'], ['12/29/2026', 'Pat', '$1,200.50'], [], ['12/30/2026', 'Sam', '']],
        'OG WA': [['Date', 'Name'], ['12/29/2026', 'WA Lead']],
        'Lead Prosper WA': [['Date'], ['12/29/2026']],
        'Walker agency ppl 6 states': [['Date', 'Email', 'UTM Campaign'], ['12/29/2026', 'a@example.com', '123']],
        'Sasoones AZ': [['Date', 'Email'], ['12/29/2026', 'az@example.com']],
        'Sasoones WA': [['Date', 'Email'], ['12/29/2026', 'wa@example.com']],
      },
      grid: {
        sheets: [{
          data: [{
            rowData: [
              { values: [{ effectiveFormat: { textFormat: { foregroundColor: { red: 0, green: 0, blue: 0 } } } }] },
              { values: [{ effectiveFormat: { textFormat: { foregroundColor: { red: 1, green: 0, blue: 0 } } } }] },
              { values: [{}] },
            ],
          }],
        }],
      },
    };
    sheetsRead.resetForTests();
    sheetsRead.setTransport(mockTransport(state));

    const [og, ogWa, prosper] = await Promise.all([
      fetchText(csvUrl('0', DOC)),
      fetchText(csvUrl('171826738', DOC)),
      fetchText(csvUrl('541453763', DOC)),
    ]);
    assert.ok(og.startsWith('Date,Name,Spend\n'), og);
    assert.ok(og.includes('"$1,200.50"') || og.includes('$1,200.50'), 'formatted currency stays formatted');
    assert.strictEqual(parseCSVRows(og).length, 4, 'header + blank row kept');
    assert.strictEqual(parseCSV(ogWa)[0].Name, 'WA Lead');
    assert.strictEqual(parseCSV(prosper).length, 1);
    assert.strictEqual(state.tokenCalls, 1, 'access token is cached');
    assert.strictEqual(state.metaCalls, 1, 'one metadata read per workbook');
    assert.strictEqual(state.batchCalls, 1, 'tabs of one workbook are batchGet together');

    const gviz = await fetchText('https://docs.google.com/spreadsheets/d/' + OTHER + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent('Sasoones AZ'));
    assert.strictEqual(parseCSV(gviz)[0].Email, 'az@example.com');
    const htmlview = await fetchText('https://docs.google.com/spreadsheets/d/' + OTHER + '/htmlview');
    assert.ok(htmlview.includes('name: "Sasoones WA"'));
    assert.ok(htmlview.includes('gid=13'));

    const colors = await readColumnColors(DOC, 'E');
    assert.strictEqual(colors.get(1), null);
    assert.strictEqual(colors.get(2), 'FF0000');
    assert.strictEqual(colors.get(3), null);
    assert.strictEqual(state.gridCalls, 1);

    // A later poll reuses metadata and the cached token.
    const beforeMeta = state.metaCalls;
    const beforeToken = state.tokenCalls;
    await fetchText(csvUrl('0', DOC));
    assert.strictEqual(state.metaCalls, beforeMeta);
    assert.strictEqual(state.tokenCalls, beforeToken);
  });

  // Without OAuth, sheet URLs stay on the public fetch path (and fail here
  // because this check does not mock docs.google.com). The important assertion
  // is that parseSheetUrl still recognizes them and oauthConfigured is false.
  sheetsRead.resetForTests();
  delete process.env.OAUTH_CLIENT_ID;
  delete process.env.OAUTH_CLIENT_SECRET;
  delete process.env.OAUTH_REFRESH_TOKEN;
  assert.strictEqual(sheetsRead.oauthConfigured(), false);
  assert.ok(sheetsRead.parseSheetUrl(csvUrl('1803672839', '1YkpQh4hR96iMtvd_bvtrT0fN0zCaLQNKl3pa6Tix8BA')));

  const big = Array.from({ length: 2600 }, (_, i) => ['r' + i, 'v']);
  const csv = await sheetsRead.valuesToCsvAsync(big);
  assert.strictEqual(csv.split('\n').length, 2600);
  assert.strictEqual(csv, sheetsRead.valuesToCsv(big));

  console.log('sheets-read-check ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
