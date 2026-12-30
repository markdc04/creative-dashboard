// Walker PPL log mirror: IMPORTRANGE failures, shared cache, original fallback.
// No live Google calls and no real lead PII. Run: node walker-ppl-log-check.js
const assert = require('assert');
const fs = require('fs');
const log = require('./walker-ppl-log');
const { errorText } = require('./error-text');
const backoff = require('./permission-backoff');

assert.strictEqual(log.MIRROR_DOC_ID, '17o1K0HjIv2VK3IhjqIMnw74hPwU8iPZ7WCwlMcQF8nc');
assert.strictEqual(log.MIRROR_GID, '948320983');
assert.strictEqual(log.MIRROR_TAB, 'Walker NW Leads Import');
assert.strictEqual(log.ORIGINAL_DOC_ID, '1gjJLZH8O_xZ7AlIX0UXWMazZxF-qsk8aK-yYvwm_hJw');
assert.strictEqual(log.ORIGINAL_GID, '1067474187');

assert.strictEqual(log.importRangeBroken(''), 'empty result');
assert.ok(log.importRangeBroken('#REF!\n'));
assert.ok(log.importRangeBroken('Loading...\n'));
assert.strictEqual(log.importRangeBroken('Date,Name\n2026-12-01,Pat'), '');

function fakeCsv(n) {
  const lines = ['Date,Name,Phone,Email,Contact Source,UTM Campaign,UTM Term,Qualified'];
  for (let i = 0; i < n; i++) {
    lines.push('12/01/2026,Lead ' + i + ',555000' + String(i).padStart(4, '0') + ',,src,111,222,Qualified');
  }
  return lines.join('\n');
}

assert.throws(() => log.usableRows('#REF!'), /#REF!/);
assert.throws(() => log.usableRows('Loading...'), /loading/i);
assert.throws(() => log.usableRows(fakeCsv(10)), /looks broken/);
assert.strictEqual(log.usableRows(fakeCsv(1000)).length, 1000);

assert.strictEqual(errorText(null), 'unknown error');
assert.strictEqual(errorText({}), 'unknown error');
assert.strictEqual(errorText(new Error('')), 'unknown error');
assert.strictEqual(errorText(new Error('write failed')), 'write failed');
assert.ok(fs.readFileSync('sasooness-sheet-sync.js', 'utf8').includes('errorText'));
assert.ok(!fs.readFileSync('bryan.js', 'utf8').includes('Live Export'));
assert.ok(!fs.readFileSync('ruy.js', 'utf8').includes('Live Export'));
assert.ok(fs.readFileSync('bryan.js', 'utf8').includes('fetchWalkerPplLog'));
assert.ok(fs.readFileSync('ruy.js', 'utf8').includes('fetchWalkerPplLog'));
assert.ok(!fs.readFileSync('bryan.js', 'utf8').includes('csvUrl(WALKER_GID'));
assert.ok(!fs.readFileSync('ruy.js', 'utf8').includes('csvUrl(WALKER_GID'));

assert.strictEqual(backoff.isPermissionError({ statusCode: 403, message: 'sheets metadata 403: The caller does not have permission' }), true);
assert.strictEqual(backoff.isPermissionError({ statusCode: 429, message: 'Quota exceeded' }), false);
assert.strictEqual(backoff.isRateLimit({ statusCode: 429, message: 'HTTP 429' }), true);
assert.ok(backoff.MAX_MS <= 15 * 60 * 1000);

(async () => {
  log.resetForTests();
  let calls = 0;
  log.setReaderForTests(async (docId, gid, label) => {
    calls += 1;
    assert.strictEqual(label, 'mirror');
    assert.strictEqual(docId, log.MIRROR_DOC_ID);
    const csv = fakeCsv(1000);
    return { csv, rows: log.usableRows(csv), source: label };
  });
  const [a, b] = await Promise.all([log.fetchWalkerPplLog(), log.fetchWalkerPplLog()]);
  assert.strictEqual(calls, 1, 'Bryan and Ruy share one mirror fetch');
  assert.strictEqual(a.rows.length, 1000);
  assert.strictEqual(b.rows, a.rows);
  await log.fetchWalkerPplLog();
  assert.strictEqual(calls, 1, 'cached rows are reused inside the TTL');

  log.resetForTests();
  const seen = [];
  log.setReaderForTests(async (docId, gid, label) => {
    seen.push(label);
    if (label === 'mirror') throw new Error('Walker PPL log IMPORTRANGE #REF!');
    const csv = fakeCsv(1000);
    return { csv, rows: log.usableRows(csv), source: label };
  });
  const fallback = await log.fetchWalkerPplLog();
  assert.deepStrictEqual(seen, ['mirror', 'original']);
  assert.strictEqual(fallback.source, 'original');

  log.resetForTests();
  log.setReaderForTests(async () => { throw new Error('Loading...'); });
  await assert.rejects(() => log.fetchWalkerPplLog(), /unreadable/);

  backoff.resetForTests();
  const key = 'doc-perm';
  const perm = Object.assign(new Error('The caller does not have permission'), { statusCode: 403 });
  backoff.notePermissionFailure(key, perm);
  assert.ok(backoff.blocked(key));
  backoff.notePermissionFailure(key, { statusCode: 429, message: 'HTTP 429' });
  assert.ok(backoff.remainingMs(key) > 0, '429 does not clear a permission backoff');
  backoff.noteSuccess(key);
  assert.strictEqual(backoff.blocked(key), false);

  const server = fs.readFileSync('server.js', 'utf8');
  assert.ok(server.includes("path === '/lb-api/events'"));
  assert.ok(server.includes('flushHeaders'));
  assert.ok(server.includes('setInterval'));
  assert.ok(server.includes('verifyLoginAsync'));

  console.log('walker-ppl-log-check ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
