// Modest backoff for Google Sheets that return permission errors (401/403).
// Rate limits (429) are not permission errors. A sheet that still works
// through the public export is not backed off. Cap is 15 minutes so restored
// access recovers on its own.
const MAX_MS = 15 * 60 * 1000;
const START_MS = 60 * 1000;

const state = new Map(); // key -> { fails, until, lastError }

function isRateLimit(err) {
  const status = err && err.statusCode;
  if (status === 429) return true;
  return /429|RESOURCE_EXHAUSTED|rate limit|quota/i.test(String((err && err.message) || err || ''));
}

function isPermissionError(err) {
  if (!err || isRateLimit(err)) return false;
  const status = err.statusCode;
  if (status === 401 || status === 403) return true;
  return /does not have permission|permission denied|\bforbidden\b|HTTP 401|HTTP 403|xlsx fetch 401|xlsx fetch 403/i.test(String(err.message || err));
}

function remainingMs(key) {
  const row = state.get(key);
  if (!row) return 0;
  return Math.max(0, row.until - Date.now());
}

function blocked(key) {
  return remainingMs(key) > 0;
}

function noteSuccess(key) {
  if (key) state.delete(key);
}

function notePermissionFailure(key, err) {
  if (!key || !isPermissionError(err)) return remainingMs(key);
  const prev = state.get(key) || { fails: 0, until: 0 };
  const fails = prev.fails + 1;
  const wait = Math.min(MAX_MS, START_MS * (2 ** Math.min(fails - 1, 4)));
  const next = { fails, until: Date.now() + wait, lastError: err };
  state.set(key, next);
  return wait;
}

function lastError(key) {
  const row = state.get(key);
  return row ? row.lastError : null;
}

function resetForTests() {
  state.clear();
}

module.exports = {
  MAX_MS, START_MS,
  isRateLimit, isPermissionError, remainingMs, blocked,
  noteSuccess, notePermissionFailure, lastError, resetForTests,
};
