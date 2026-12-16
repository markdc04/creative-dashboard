// One in-flight run per poll, and at most two background polls at once. A slow Google
// fetch used to overlap the next setInterval tick, so several full sheet copies sat in
// the heap together and the process ran out of memory.

function singleFlight(fn) {
  let pending = null;
  return function singleFlightWrapped() {
    if (pending) return pending;
    const run = Promise.resolve().then(() => fn.apply(this, arguments));
    pending = run.finally(() => { pending = null; });
    return pending;
  };
}

function createLimiter(max) {
  let active = 0;
  const queue = [];
  function pump() {
    while (active < max && queue.length) {
      const job = queue.shift();
      active++;
      Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => { active--; pump(); });
    }
  }
  return function limit(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      pump();
    });
  };
}

// Shared by every background sheet poll. Two at a time is enough to make progress
// and low enough that a boot no longer fetches every workbook in parallel.
const background = createLimiter(2);

// Runs fn after startDelayMs, then again intervalMs after each run finishes.
// setInterval would fire the next tick even while the previous fetch was still open.
function schedulePoll(fn, intervalMs, startDelayMs) {
  let timer = null;
  let stopped = false;
  function tick() {
    background(() => fn()).catch((err) => {
      console.error('scheduled poll failed:', err && err.message ? err.message : err);
    }).finally(() => {
      if (!stopped) timer = setTimeout(tick, intervalMs);
    });
  }
  timer = setTimeout(tick, startDelayMs || 0);
  return function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

module.exports = { singleFlight, createLimiter, schedulePoll, background };
