const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const auth = require('./auth');
const { csvUrl: sharedCsvUrl, fetchText, parseCSV, num, toISODate } = require('./csv-utils');
const sasooness = require('./sasooness');
const { syncSasoonessSheet } = require('./sasooness-sheet-sync');
const { syncClientSheets } = require('./client-sheet-sync');
const overview = require('./overview');
const clientDetails = require('./client-details');
const km = require('./km');
const bryan = require('./bryan');
const ruy = require('./ruy');
const jfine = require('./jfine');
const paOverflow = require('./pa-overflow');
const henningsen = require('./henningsen');
const b2b = require('./b2b');
const clientView = require('./client-view');
const layoutStore = require('./layout-store');
const walker = require('./walker');
const { singleFlight, schedulePoll } = require('./poll-schedule');

const DOC_ID = '1YkpQh4hR96iMtvd_bvtrT0fN0zCaLQNKl3pa6Tix8BA';

// Daily-granular source tabs. Google/Meta give per-day spend per ad; CA/NW QMVA give per-lead
// revenue ("Payout") per ad. Joined by Ad ID into a compact per-day-per-ad fact table below.
//
// IMPORTANT: CA/NW QMVA are lead-level sheets and also contain personal data (name, email,
// phone). Only three columns are ever read from them — Date, AD ID, Payout — and only those
// three fields are kept in memory; every other column (including all PII) is dropped the
// instant a row is parsed and is never written to a variable, logged, or sent to the client.
const SOURCES = {
  googleSpend: { gid: '1803672839', kind: 'spend', platform: 'GOOGLE', dayField: 'Day', adIdField: 'Ad ID', amountField: 'Cost (Spend)', nameField: 'Ad Name', campaignField: 'Campaign Name', campaignIdField: 'Campaign ID' },
  caRevenue:   { gid: '1896619489', kind: 'revenue', dayField: 'Date', adIdField: 'AD ID', amountField: 'Payout' },
  nwRevenue:   { gid: '1741267253', kind: 'revenue', dayField: 'Date', adIdField: 'AD ID', amountField: 'Payout' },
};

// Creative asset/metadata lookup by Ad ID: YouTube URL, landing page URL, Frame.io URL, file name.
const CREATIVE_META_GID = '1768337683';

// "Creative Tracker 1" — a pre-joined, one-row-per-Ad-ID master sheet with genuinely accurate
// all-time QMVA/Leads/Accepted Leads/Cost Per Lead columns (unlike our own row-counting attempt
// against the raw CA/NW QMVA payout sheets, which only ever logs already-accepted leads and
// therefore can't distinguish submitted vs. accepted). These are all-time totals only — there's
// no daily breakdown available — so the client only surfaces them when no date filter is active.
const CREATIVE_TRACKER_GID = '623888576';

// A separate "Creative Credit Survey" spreadsheet (Nichole's crediting tool) — a second,
// independent source for Editor/Copy Writer/Actor/Hook Type, keyed by the creative's file name
// rather than Ad ID. Used only to fill in whatever the primary metadata sheet is still missing
// for a given fileName, never to overwrite a value the primary sheet already has.
const EXTRA_CREDITS_DOC_ID = '1m_2QOFms0_17c0KNNA_YTM0WtS9wFyy8bt4hNuhdBno';
const EXTRA_CREDITS_GID = '0';

// Two minutes. Polling every 30s from one Render IP made Google throttle the public CSV
// exports. The pages still read the in-memory cache, so a manual refresh stays instant.
// POLL_MS overrides this (milliseconds) when it is set to a positive number.
const POLL_MS = Number(process.env.POLL_MS) > 0 ? Number(process.env.POLL_MS) : 120000;
const PORT = process.env.PORT || 4174;

let cache = { rows: [], updatedAt: null, hash: null };

// Who's logged in and when — a simple visit log, persisted to a local JSON file so it survives
// a server restart (not a deploy, since the disk resets then, but good enough for "who's been
// on recently"), kept as real history rather than trimmed to a short recent window. Capped
// to the most recent 5000 entries just as a sanity ceiling.
const VISIT_LOG_PATH = path.join(__dirname, 'visit-log.json');
let visitLog = [];
try { visitLog = JSON.parse(fs.readFileSync(VISIT_LOG_PATH, 'utf8')); } catch (err) { visitLog = []; }
// A human label for which page was visited — independent of who visited it (a client's own
// scope always resolves to their one page anyway, so this one mapping covers everyone).
function pageLabel(pathname) {
  if (pathname === '/') return 'Leaderboard';
  if (pathname.startsWith('/dashboard')) return 'Creative Dashboard';
  if (pathname.startsWith('/sasooness')) return 'Sasooness';
  if (pathname.startsWith('/km')) return 'KM';
  if (pathname.startsWith('/bryan')) return 'Bryan';
  if (pathname.startsWith('/ruy')) return 'Ruy Mireles';
  if (pathname.startsWith('/jfine')) return 'J Fine Law';
  if (pathname.startsWith('/henningsen')) return 'Henningsen Injury Attorneys';
  if (pathname.startsWith('/overview')) return 'All Clients Overview';
  return pathname;
}
function recordVisit(name, page) {
  visitLog.push({ name, page, at: Date.now() });
  if (visitLog.length > 5000) visitLog = visitLog.slice(-5000);
  fs.writeFile(VISIT_LOG_PATH, JSON.stringify(visitLog), () => {});
}
let clients = []; // SSE response objects
let lastGoodAssets = {}; // adId -> asset/metadata object, kept across polls where the metadata
                          // sheet comes back broken (e.g. a formula error) so a temporary sheet
                          // outage doesn't wipe out already-known Hook Type/Actor/Writer/Editor data
let lastGoodLeadStats = {}; // adId -> { leads, qmva }, same staleness-guard as lastGoodAssets

function csvUrl(gid, docId = DOC_ID) {
  return sharedCsvUrl(gid, docId);
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}
// Same FNV-1a as fnv1a(parts.join('')), without building that joined string.
function fnv1aParts(parts) {
  let h = 0x811c9dc5;
  for (let p = 0; p < parts.length; p++) {
    const str = parts[p];
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16);
}

// The same person gets typed with inconsistent casing across rows/sheets ("zeke", "Zeke",
// "ZEKE" all show up) which otherwise splits them into separate Actor/Writer/Editor entries.
// Normalize to one canonical Title Case form so they always merge into a single person.
function normalizeName(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  return s.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

// Jeff A and Rhonda are on-camera talent, not writers — some sheet rows still have them typed
// into the Writer column. Swap them into Actor (and bump whoever was there into Writer) rather
// than editing the source sheet, since this is a known, consistent mislabeling.
const ACTOR_ONLY_NAMES = new Set(['Jeff A', 'Rhonda']);
function fixActorWriterRoles(a) {
  if (ACTOR_ONLY_NAMES.has(a.writer)) {
    const displacedActor = a.actor;
    a.actor = a.writer;
    a.writer = displacedActor;
  }
}

// The sheet's own Actor/Writer/Editor/Hook Type columns are frequently mistyped or shifted
// (e.g. a hook phrase like "Reduce Their Fear" typed into the Writer column). The file's own
// naming convention is reliable instead — it's always a run of {...} segments ending in
// {hook}_{actor}_{writer}_{editor} — so when a name has at least 4 bracket segments, derive
// roles from position counted from the end rather than trusting the sheet columns.
function rolesFromName(name) {
  const groups = String(name || '').match(/\{([^}]*)\}/g);
  if (!groups || groups.length < 4) return null;
  const n = groups.length;
  const trim = (s) => s.slice(1, -1).trim();
  return {
    hookType: trim(groups[n - 4]),
    actor: trim(groups[n - 3]),
    writer: trim(groups[n - 2]),
    editor: trim(groups[n - 1]),
  };
}

function isDateLike(v) {
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s);
}

async function fetchSource(key) {
  const cfg = SOURCES[key];
  const text = await fetchText(csvUrl(cfg.gid));
  return parseCSV(text);
}

async function pollAll() {
  try {
    const [googleRaw, caRaw, nwRaw, metaCsv, trackerCsv, extraCreditsCsv] = await Promise.all([
      fetchSource('googleSpend'),
      fetchSource('caRevenue'),
      fetchSource('nwRevenue'),
      fetchText(csvUrl(CREATIVE_META_GID)),
      fetchText(csvUrl(CREATIVE_TRACKER_GID)),
      fetchText(csvUrl(EXTRA_CREDITS_GID, EXTRA_CREDITS_DOC_ID)),
    ]);
    const creativeMetaRaw = parseCSV(metaCsv);
    const creativeTrackerRaw = parseCSV(trackerCsv);
    const extraCreditsRaw = parseCSV(extraCreditsCsv);

    // Merge the extra credit-survey rows by fileName ("Frame file name" there) — first
    // non-blank value per field wins across duplicate rows for the same file, same pattern as
    // the primary metadata merge below.
    const extraCreditsByFileName = {};
    for (const r of extraCreditsRaw) {
      const fileName = (r['Frame file name'] || '').trim();
      if (!fileName) continue;
      if (!extraCreditsByFileName[fileName]) {
        extraCreditsByFileName[fileName] = { actor: '', writer: '', editor: '', hookType: '', displayName: '' };
      }
      const c = extraCreditsByFileName[fileName];
      if (!c.actor && r['ACTOR']) c.actor = normalizeName(r['ACTOR']);
      if (!c.writer && r['COPY WRITERS']) c.writer = normalizeName(r['COPY WRITERS']);
      if (!c.editor && r['EDITOR']) c.editor = normalizeName(r['EDITOR']);
      if (!c.hookType && r['HOOK_TYPE'] && !isDateLike(r['HOOK_TYPE'])) c.hookType = r['HOOK_TYPE'];
      // "naming convention" holds the agreed full display name for this creative — use it
      // verbatim (whole string, all {...} segments) rather than just its first part.
      if (!c.displayName && r['naming convention'] && r['naming convention'].trim()) {
        c.displayName = r['naming convention'].trim();
      }
    }

    const adMeta = {}; // adId -> { adName, campaignName, platform }
    const assets = {}; // adId -> { youtubeUrl, landingPageUrl, frameIoUrl, fileName, videoTitle }
    const daily = {}; // `${date}|${adId}` -> { date, adId, spend, revenue }

    const bump = (date, adId, field, amount) => {
      if (!date || !adId || !amount) return;
      const key = date + '|' + adId;
      if (!daily[key]) daily[key] = { date, adId, spend: 0, revenue: 0 };
      daily[key][field] += amount;
    };

    for (const r of googleRaw) {
      const cfg = SOURCES.googleSpend;
      const adId = (r[cfg.adIdField] || '').trim();
      const date = toISODate(r[cfg.dayField]);
      if (!adId || !date) continue;
      if (!adMeta[adId]) {
        adMeta[adId] = {
          adName: r[cfg.nameField] || adId,
          campaignName: r[cfg.campaignField] || '',
          campaignId: (r[cfg.campaignIdField] || '').trim(),
          platform: cfg.platform,
        };
      }
      bump(date, adId, 'spend', num(r[cfg.amountField]));
    }

    // Sheet10 has duplicate rows per Ad ID (one per campaign it ran under); many of those
    // duplicates are missing Hook Type/Actor/Writer/Editor. Merge field-by-field across all
    // rows for an Ad ID instead of taking just the first row, so a populated value from any
    // row wins rather than an early blank duplicate shadowing it.
    for (const r of creativeMetaRaw) {
      const adId = (r['adId'] || '').trim();
      if (!adId) continue;
      if (!assets[adId]) {
        assets[adId] = {
          youtubeUrl: '', landingPageUrl: '', frameIoUrl: '', fileName: '', videoTitle: '',
          hookType: '', actor: '', writer: '', editor: '', dateUploaded: '', displayName: '',
        };
      }
      const a = assets[adId];
      if (!a.youtubeUrl && r['youtubeUrl']) a.youtubeUrl = r['youtubeUrl'];
      if (!a.landingPageUrl && r['LandingpageUrl']) a.landingPageUrl = r['LandingpageUrl'];
      if (!a.frameIoUrl && r['frame.ioLink']) a.frameIoUrl = r['frame.ioLink'];
      if (!a.fileName && r['fileName']) a.fileName = r['fileName'];
      if (!a.videoTitle && r['videoTitle']) a.videoTitle = r['videoTitle'];
      // Some rows have a date typed into "Hook Type" by mistake (belongs in Date Uploaded) —
      // treat date-shaped values as blank so a stray date never shows as a hook type.
      if (!a.hookType && r['Hook Type'] && !isDateLike(r['Hook Type'])) a.hookType = r['Hook Type'];
      if (!a.actor && r['Actor']) a.actor = normalizeName(r['Actor']);
      if (!a.writer && r['Writer']) a.writer = normalizeName(r['Writer']);
      if (!a.editor && r['Editor']) a.editor = normalizeName(r['Editor']);
      if (!a.dateUploaded && r['Date Uploaded']) a.dateUploaded = r['Date Uploaded'];
    }

    // The metadata sheet occasionally comes back broken (e.g. a formula error like #VALUE!
    // collapses its whole CSV export to a single line) — a suspiciously low row count means
    // that happened, so fall back to the last known-good metadata instead of blanking
    // everyone's Hook Type/Actor/Writer/Editor/fileName out.
    let effectiveAssets = assets;
    if (creativeMetaRaw.length < 100) {
      console.warn(`[${new Date().toISOString()}] creative metadata sheet looks broken (${creativeMetaRaw.length} rows) — reusing last known-good metadata`);
      effectiveAssets = lastGoodAssets;
    } else {
      lastGoodAssets = assets;
    }

    // Fill in whatever the primary sheet is still missing (Actor/Writer/Editor/Hook Type) from
    // the extra credit-survey source, joined by fileName — never overwrites a value the
    // primary sheet already supplied.
    if (extraCreditsRaw.length) {
      for (const adId in effectiveAssets) {
        const a = effectiveAssets[adId];
        const extra = a.fileName && extraCreditsByFileName[a.fileName.trim()];
        if (!extra) continue;
        if (!a.actor && extra.actor) a.actor = extra.actor;
        if (!a.writer && extra.writer) a.writer = extra.writer;
        if (!a.editor && extra.editor) a.editor = extra.editor;
        if (!a.hookType && extra.hookType) a.hookType = extra.hookType;
        if (!a.displayName && extra.displayName) a.displayName = extra.displayName;
      }
    }

    for (const adId in effectiveAssets) {
      const a = effectiveAssets[adId];
      const roles = rolesFromName(a.displayName || a.fileName);
      if (roles) {
        a.hookType = roles.hookType;
        a.actor = normalizeName(roles.actor);
        a.writer = normalizeName(roles.writer);
        a.editor = normalizeName(roles.editor);
      } else {
        fixActorWriterRoles(a);
      }
    }

    // Revenue sheets: read ONLY Date, AD ID, Payout. Every other field on `r` (name, email,
    // phone, incident details, ...) is discarded here and never touched again.
    for (const raw of [caRaw, nwRaw]) {
      for (const r of raw) {
        const adId = (r['AD ID'] || '').trim();
        const date = toISODate(r['Date']);
        const payout = num(r['Payout']);
        if (!adId || !date || !payout) continue;
        bump(date, adId, 'revenue', payout);
      }
    }

    // Creative Tracker 1's own Leads/QMVA columns are genuinely accurate (unlike counting rows
    // in the raw CA/NW sheets, which only ever logs already-accepted leads). All-time totals
    // only — same broken-sheet fallback pattern as the metadata merge above.
    const leadStats = {}; // adId -> { leads, qmva }
    for (const r of creativeTrackerRaw) {
      const adId = (r['Ad ID'] || '').trim();
      if (!adId) continue;
      leadStats[adId] = { leads: num(r['Leads']), qmva: num(r['QMVA']) };
    }
    let effectiveLeadStats = leadStats;
    if (creativeTrackerRaw.length < 100) {
      console.warn(`[${new Date().toISOString()}] creative tracker sheet looks broken (${creativeTrackerRaw.length} rows) — reusing last known-good lead stats`);
      effectiveLeadStats = lastGoodLeadStats;
    } else {
      lastGoodLeadStats = leadStats;
    }

    const rows = Object.values(daily).map((d) => {
      const meta = adMeta[d.adId] || { adName: 'Ad ' + d.adId, campaignName: '', platform: 'UNKNOWN' };
      const asset = effectiveAssets[d.adId] || {};
      const lead = effectiveLeadStats[d.adId] || {};
      return {
        date: d.date,
        adId: d.adId,
        adName: meta.adName,
        campaignName: meta.campaignName,
        campaignId: meta.campaignId || '',
        platform: meta.platform,
        spend: Math.round(d.spend * 100) / 100,
        revenue: Math.round(d.revenue * 100) / 100,
        leadsAllTime: lead.leads || 0,
        qmvaAllTime: lead.qmva || 0,
        youtubeUrl: asset.youtubeUrl || '',
        landingPageUrl: asset.landingPageUrl || '',
        frameIoUrl: asset.frameIoUrl || '',
        fileName: asset.fileName || '',
        displayName: asset.displayName || '',
        hookType: asset.hookType || '',
        actor: asset.actor || '',
        writer: asset.writer || '',
        editor: asset.editor || '',
        dateUploaded: asset.dateUploaded || '',
      };
    });

    // Include a fingerprint of the metadata fields too — spend/revenue totals alone don't
    // change when someone only fills in Hook Type/Actor/Writer/Editor/Date Uploaded, so a
    // hash based on money alone would never notice a metadata-only edit and go stale forever.
    const metaParts = [];
    for (let i = 0; i < rows.length; i++) {
      if (i) metaParts.push('~');
      const r = rows[i];
      metaParts.push(r.fileName + '|' + r.displayName + '|' + r.hookType + '|' + r.actor + '|' + r.writer + '|' + r.editor + '|' + r.dateUploaded + '|' + r.leadsAllTime + '|' + r.qmvaAllTime);
    }
    const metaFingerprint = fnv1aParts(metaParts);
    const hash = rows.length + ':' + rows.reduce((a, r) => a + r.spend + r.revenue, 0).toFixed(2) + ':' + metaFingerprint;
    if (cache.rows.length > 20 && rows.length < cache.rows.length * 0.5) {
      console.warn(`[${new Date().toISOString()}] ignoring suspiciously short fetch (${rows.length} rows vs cached ${cache.rows.length})`);
      return;
    }
    if (cache.hash !== hash) {
      cache = { rows, hash, updatedAt: Date.now() };
      broadcast();
      console.log(`[${new Date().toISOString()}] updated: ${rows.length} day/ad rows`);
    }
    // Sasooness's Google spend is a filter over this same already-fetched sheet — no separate
    // request for it.
    sasooness.updateGoogleSpend(rows);
    km.updateGoogleSpend(rows);
    bryan.updateGoogleSpend(rows);
    ruy.updateGoogleSpend(rows);
    jfine.updateGoogleSpend(rows);
    henningsen.updateGoogleSpend(rows);
  } catch (err) {
    console.error('poll error:', require('./error-text').errorText(err));
  }
}

function dropClient(res) {
  clients = clients.filter((c) => c !== res);
}
function broadcast() {
  const payload = `event: update\ndata: ${JSON.stringify({ updatedAt: cache.updatedAt })}\n\n`;
  for (const res of clients.slice()) {
    if (res.writableEnded || res.destroyed) { dropClient(res); continue; }
    try { res.write(payload); }
    catch (err) { dropClient(res); }
  }
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

// YouTube's oEmbed endpoint doesn't include view count, and pulling it in requires either a
// paid Data API key or scraping the public watch page's embedded JSON — we do the latter here,
// with an in-memory cache (1 hour) since it's a network fetch per video, not something to redo
// on every panel open.
const viewCountCache = new Map(); // ytId -> { views, at }
const VIEW_CACHE_MS = 60 * 60 * 1000;

async function fetchViewCount(ytId) {
  const cached = viewCountCache.get(ytId);
  if (cached && Date.now() - cached.at < VIEW_CACHE_MS) return cached.views;
  // Datacenter IPs (like Render's) commonly get served an EU cookie-consent interstitial
  // instead of the real watch page, which has no videoDetails at all — the CONSENT cookie
  // bypasses that.
  const html = await fetchText(`https://www.youtube.com/watch?v=${ytId}`, 5, {
    'Cookie': 'CONSENT=YES+1',
    'Accept-Language': 'en-US,en;q=0.9',
  });
  // The page also embeds viewCount for unrelated sidebar/recommended videos, so scope the
  // search to the "videoDetails" block (unique, describes only the video being watched).
  const idx = html.indexOf('"videoDetails"');
  const m = idx === -1 ? null : /"viewCount":"(\d+)"/.exec(html.slice(idx, idx + 3000));
  const views = m ? Number(m[1]) : null;
  if (views == null) {
    console.warn(`[${new Date().toISOString()}] view count lookup failed for ${ytId} — page length ${html.length}, has videoDetails: ${idx !== -1}`);
  }
  viewCountCache.set(ytId, { views, at: Date.now() });
  if (viewCountCache.size > 400) {
    const oldest = viewCountCache.keys().next().value;
    if (oldest != null) viewCountCache.delete(oldest);
  }
  return views;
}

// Only these dashboard files are readable without a login (the login page borrows its look from them).
const PUBLIC_ASSETS = new Set([
  '/dashboard/style.css', '/dashboard/logo-loudr.png', '/dashboard/favicon.svg',
  // The PWA install assets: the login page (the only page a logged-out visitor can reach) links
  // all of these, and the manifest/service worker must themselves be fetchable without a session
  // for "Add to Home Screen" to work before a user has ever logged in.
  '/sw.js', '/shared/manifest.json', '/shared/pwa.js',
  '/shared/icon-192.png', '/shared/icon-512.png', '/shared/apple-touch-icon.png',
]);
const LEADERBOARD_API = new Set(['/api/data', '/api/views', '/api/refresh', '/api/events']);
const LOGIN_HTML = fs.readFileSync(path.join(__dirname, 'login.html'), 'utf8');

function clientIp(req) { return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || ''; }
function esc(v) { return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function safeNext(n) { return typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/dashboard/'; }
// A client account's own dashboard. "leaderboard" is a virtual scope (the shared creative-team
// login) whose page lives at the site root rather than under its own path.
function scopeHome(scope) { return scope === 'leaderboard' || scope === 'creative' ? '/' : '/' + scope + '/'; }
function sessionCookie(req, value, maxAgeSec) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `sid=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}
function sendLogin(res, { username = '', next = '/dashboard/', error = '' } = {}) {
  const html = LOGIN_HTML.replace('__USERNAME__', esc(username)).replace('__NEXT__', esc(next))
    .replace('__ERRHIDDEN__', error ? '' : 'hidden').replace('__ERRMSG__', esc(error));
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

// Gzips every compressible response (JSON API payloads, HTML, JS, CSS, SVG) transparently, without
// touching any of the ~70 individual res.writeHead/res.end call sites below. The Walker and Data
// Analysis API responses in particular run into the hundreds of KB of JSON on a cold cache, so this
// is a real transfer-time win, not just a static-asset nicety. /api/events (the SSE stream) is left
// completely alone — it writes multiple chunks over a connection that never calls res.end, which
// this wrapper (correctly) only hooks into.
const COMPRESSIBLE_CONTENT_TYPE = /json|javascript|css|html|svg\+xml|text\/plain/;
function isSsePath(url) {
  const path = String(url || '').split('?')[0];
  return path === '/api/events' || path === '/lb-api/events';
}

function enableCompression(req, res) {
  // /lb-api/events is rewritten to /api/events only after this wrapper runs.
  // Skipping compression solely for /api/events left the leaderboard SSE stream
  // with writeHead delayed until res.end, which never comes, and Render 502s.
  if (isSsePath(req.url)) return;
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return;
  const rawWriteHead = res.writeHead.bind(res);
  const rawEnd = res.end.bind(res);
  let status = 200, headers = null;
  res.writeHead = (code, hdrs) => { status = code; headers = hdrs || {}; return res; };
  res.end = (body) => {
    const contentType = (headers && headers['Content-Type']) || '';
    if (!headers || !body || (typeof body !== 'string' && !Buffer.isBuffer(body)) || !COMPRESSIBLE_CONTENT_TYPE.test(contentType)) {
      if (headers) rawWriteHead(status, headers);
      return rawEnd(body);
    }
    zlib.gzip(body, (err, compressed) => {
      if (err) { rawWriteHead(status, headers); rawEnd(body); return; }
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      rawWriteHead(status, headers);
      rawEnd(compressed);
    });
    return res;
  };
}

const server = http.createServer((req, res) => {
  enableCompression(req, res);
  const url = new URL(req.url, `http://${req.headers.host}`);

  // The leaderboard's data feed lives under /lb-api/ but is really just the same /api/ feed the
  // creative dashboard uses — rewritten here so both share one set of handlers below. Every
  // route requires login now (checked further down); the leaderboard is no longer public.
  if (url.pathname.startsWith('/lb-api/')) {
    const apiPath = '/api/' + url.pathname.slice('/lb-api/'.length);
    if (!LEADERBOARD_API.has(apiPath)) { res.writeHead(404); res.end('Not found'); return; }
    url.pathname = apiPath;
  }

  if (url.pathname === '/login' && req.method === 'GET') {
    sendLogin(res, { next: safeNext(url.searchParams.get('next')), username: url.searchParams.get('u') || '', error: url.searchParams.get('error') === '1' ? 'Incorrect username or password.' : url.searchParams.get('error') === 'locked' ? 'Too many attempts. Try again in 15 minutes.' : '' });
    return;
  }

  if (url.pathname === '/login' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 2000) req.destroy(); });
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const username = form.get('username') || '';
      const next = safeNext(form.get('next'));
      const ip = clientIp(req);
      if (auth.isLocked(ip)) { res.writeHead(302, { Location: '/login?error=locked' }); res.end(); return; }
      auth.verifyLoginAsync(username, form.get('password')).then((user) => {
        if (!user) {
          auth.noteFailure(ip);
          res.writeHead(302, { Location: '/login?error=1&u=' + encodeURIComponent(username.slice(0, 40)) + '&next=' + encodeURIComponent(next) });
          res.end();
          return;
        }
        auth.clearFailures(ip);
        // Not logged here — the redirect below lands on an actual page, which the page-load
        // logger further down records, so a login and a page visit are never counted twice.
        // A client login ignores whatever `next` said (it may have been aimed at a page they can't
        // reach) and always lands on their own dashboard; everyone else keeps the page they asked for.
        const dest = user.role === 'client' ? scopeHome(user.scope) : next;
        res.writeHead(302, { 'Set-Cookie': sessionCookie(req, auth.makeSession(user), Math.floor(auth.SESSION_MS / 1000)), Location: dest });
        res.end();
      }).catch((err) => {
        console.error('login failed:', require('./error-text').errorText(err));
        res.writeHead(302, { Location: '/login?error=1' });
        res.end();
      });
    });
    return;
  }

  if (url.pathname === '/logout') {
    res.writeHead(302, { 'Set-Cookie': sessionCookie(req, '', 0), Location: '/login' });
    res.end();
    return;
  }

  const session = auth.readSession(req.headers.cookie);
  // Every route needs a login now (the leaderboard used to be the public front door; it isn't
  // anymore), except the login page itself and the handful of static assets the login page
  // renders with. Once logged in, a role further limits which paths it may reach at all.
  const isApiPath = url.pathname.startsWith('/api/') || url.pathname.includes('-api/');
  if (!session && !PUBLIC_ASSETS.has(url.pathname)) {
    if (isApiPath) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'login required' }));
    } else {
      res.writeHead(302, { Location: '/login?next=' + encodeURIComponent(url.pathname) });
      res.end();
    }
    return;
  }

  function roleHome(s) { return s.role === 'client' ? scopeHome(s.scope) : '/'; }
  // A grant name covers that dashboard's pages and its API. Walker and Data Analysis share
  // /walker-api, so either grant opens those endpoints; the HTML stays on its own path.
  // /clients is the old bookmark for the Creative Dashboard.
  function grantCovers(pathname, page) {
    if (page === 'walker') return pathname === '/walker' || pathname.startsWith('/walker/') || pathname.startsWith('/walker-api/');
    if (page === 'walker-data') return pathname === '/walker-data' || pathname.startsWith('/walker-data/') || pathname.startsWith('/walker-api/');
    if (page === 'overview') return pathname === '/overview' || pathname.startsWith('/overview/') || pathname.startsWith('/overview-api/');
    if (page === 'dashboard') return pathname === '/dashboard' || pathname.startsWith('/dashboard/') || pathname === '/clients' || pathname.startsWith('/clients/');
    const base = '/' + page;
    return pathname === base || pathname.startsWith(base + '/') || pathname.startsWith(base + '-api/');
  }
  // Leaderboard files (style.css, app.js, the logo) live at the site root, next to the /api
  // feeds that page uses. One path segment that isn't a dashboard name is a root asset.
  // Everything else is denied unless a grant names it.
  const ROOT_RESERVED = new Set(['dashboard', 'sasooness', 'km', 'bryan', 'ruy', 'jfine', 'henningsen', 'walker', 'walker-data', 'b2b', 'overview', 'clients', 'login', 'logout', 'api']);
  function leaderboardRoot(pathname) {
    if (pathname === '/' || pathname === '/leaderboard' || pathname === '/leaderboard/') return true;
    if (LEADERBOARD_API.has(pathname) || pathname === '/api/me') return true;
    const seg = /^\/([^/]+)$/.exec(pathname);
    if (!seg || seg[1].includes('-api') || ROOT_RESERVED.has(seg[1])) return false;
    return true;
  }
  function pathAllowed(s, pathname) {
    if (s.role === 'admin') return true;
    if (pathname.startsWith('/shared/') || PUBLIC_ASSETS.has(pathname)) return true;
    if (s.role !== 'client') return false;
    // Deny by default. "creative" gets the leaderboard, the Creative Dashboard, and any
    // pages named on the user (Lucia: b2b). "leaderboard" (creatives@) gets the root only.
    if (s.scope === 'leaderboard' || s.scope === 'creative') {
      if (leaderboardRoot(pathname)) return true;
      const pages = s.scope === 'creative' ? ['dashboard', ...auth.extraPages(s)] : auth.extraPages(s);
      return pages.some((page) => grantCovers(pathname, page));
    }
    // One home dashboard, plus any extra pages on the user. /api/me is only opened when
    // there is an extra page, so the sidebar can be built; a single-dashboard client stays as before.
    const extra = auth.extraPages(s);
    if (pathname === '/api/me' && extra.length > 0) return true;
    return [s.scope, ...extra].filter(Boolean).some((page) => grantCovers(pathname, page));
  }
  if (session && !pathAllowed(session, url.pathname)) {
    if (isApiPath) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden' }));
    } else {
      res.writeHead(302, { Location: roleHome(session) });
      res.end();
    }
    return;
  }

  if (url.pathname === '/api/me') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ...session, extra: auth.extraPages(session), overview: auth.canSeeOverview(session) }));
    return;
  }

  // All Clients Overview: only the allow-listed account(s) (auth.js OVERVIEW_USERS), admins
  // included — everyone else gets a 403 on the data and a "You don't have access" page.
  if (url.pathname === '/overview' || url.pathname.startsWith('/overview/') || url.pathname.startsWith('/overview-api/')) {
    if (!auth.canSeeOverview(session)) {
      if (url.pathname.startsWith('/overview-api/')) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'forbidden' })); }
      else if (!session) { res.writeHead(302, { Location: '/login?next=' + encodeURIComponent(url.pathname) }); res.end(); }
      else {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>No access — Loudr Media</title>' +
          '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#eee;font:16px Inter,system-ui,sans-serif;padding:16px}div{max-width:420px;text-align:center}h1{font-size:22px;margin:0 0 10px}a{color:#f5c84b}</style></head>' +
          '<body><div><h1>You don\'t have access</h1><p>The All Clients Overview is limited to specific accounts. Ask Jeremiah if you need it.</p><p><a href="' + roleHome(session) + '">Back to your dashboard</a></p></div></body></html>');
      }
      return;
    }
    if (url.pathname === '/overview-api/data') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(overview.getData()));
      return;
    }
    if (url.pathname === '/overview-api/refresh' && req.method === 'POST') {
      overview.poll().finally(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(overview.getData())); });
      return;
    }
  }

  // KPI tile ordering, per dashboard + program. Anyone logged in can read the saved order (so
  // clients get the same layout an admin picked); only Mark can write one, same gate as /api/visits.
  if (url.pathname === '/api/layout' && req.method === 'GET') {
    const board = url.searchParams.get('board') || '';
    const program = url.searchParams.get('program') || 'default';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ order: layoutStore.get(board, program) }));
    return;
  }

  if (url.pathname === '/api/layout' && req.method === 'POST') {
    if (!session || session.name !== 'Mark') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy(); });
    req.on('end', () => {
      try {
        const { board, program, order } = JSON.parse(body);
        // `order` is an array of tile labels for a KPI row, or a {order,hidden,titles} object for
        // whole-panel layout — either way, just whatever shape the caller wants read back later.
        if (!board || typeof board !== 'string' || order == null) throw new Error('bad payload');
        layoutStore.set(board, program || 'default', order);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad request' }));
      }
    });
    return;
  }

  if (url.pathname === '/api/visits') {
    // Login history is Mark's own view only — every other account gets a flat 403, not just a
    // hidden button, so the data itself can't be read by guessing the endpoint.
    if (!session || session.name !== 'Mark') {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ visits: [...visitLog].reverse() }));
    return;
  }

  if (url.pathname === '/api/views') {
    const ytId = url.searchParams.get('id') || '';
    if (!/^[A-Za-z0-9_-]{6,}$/.test(ytId)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid id' }));
      return;
    }
    fetchViewCount(ytId)
      .then((views) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ views }));
      })
      .catch(() => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ views: null }));
      });
    return;
  }

  if (url.pathname === '/api/data') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ rows: cache.rows, updatedAt: cache.updatedAt }));
    return;
  }

  if (url.pathname === '/api/refresh' && req.method === 'POST') {
    runLeaderboardPoll().finally(() => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ rows: cache.rows, updatedAt: cache.updatedAt }));
    });
    return;
  }

  if (url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    res.write(':\n\n');
    clients.push(res);
    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      try { res.write(':\n\n'); } catch (err) { drop(); }
    }, 25000);
    const drop = () => {
      clearInterval(heartbeat);
      dropClient(res);
    };
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', drop);
    return;
  }

  // An admin can preview exactly what a client sees — same limited payload and page a real client
  // login gets — via ?view=client, with no separate credentials and without touching their own
  // admin session. The flag itself only reaches this one page request (a relative <script src>
  // or fetch() from the page never repeats the parent URL's query string), so it's recorded in a
  // short-lived cookie on that request and read back on every asset/API request that follows,
  // rather than relying on ?view=client being present every time. ?view=exit clears it.
  const previewScope = (/(?:^|;\s*)pv=([a-z]+)/.exec(req.headers.cookie || '') || [])[1] || null;
  const pathScope = /^\/(sasooness|km|bryan|ruy|jfine|henningsen)(?:\/|-api\/data$|$)/.exec(url.pathname);
  let effectivePreviewScope = previewScope;
  if (!!session && session.role === 'admin' && pathScope) {
    if (url.searchParams.get('view') === 'client') {
      effectivePreviewScope = pathScope[1];
      res.setHeader('Set-Cookie', `pv=${pathScope[1]}; Path=/; Max-Age=3600; SameSite=Lax`);
    } else if (url.searchParams.get('view') === 'exit') {
      effectivePreviewScope = null;
      res.setHeader('Set-Cookie', 'pv=; Path=/; Max-Age=0');
    }
  }
  const clientPreview = !!session && session.role === 'admin' && !!pathScope && effectivePreviewScope === pathScope[1];
  const wantsClientView = !!session && (session.role === 'client' || clientPreview);

  // Pack numbers are the same object the overview uses. Whop is added only for an
  // admin who is not previewing the client view, so a client login never receives it.
  function withBilling(data, keys) {
    const includeWhop = !!(session && session.role === 'admin' && !clientPreview);
    const out = Object.assign({}, data, { billing: overview.billingFor(keys, { includeWhop }) });
    if (includeWhop) out.details = clientDetails.forKeys(keys);
    return out;
  }

  if (url.pathname === '/sasooness-api/data') {
    const data = wantsClientView ? clientView.sasoonessClientData(sasooness.getClientSheet()) : sasooness.getData();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(withBilling(data, ['sasooness-wa', 'sasooness-az'])));
    return;
  }

  if (url.pathname === '/km-api/data') {
    const data = wantsClientView ? clientView.simplifyCases(km.getData().cases) : km.getData();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(withBilling(data, ['km'])));
    return;
  }

  if (url.pathname === '/bryan-api/data') {
    const data = wantsClientView ? clientView.simplifyLeads(bryan.getData().leads) : bryan.getData();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(withBilling(data, ['bryan'])));
    return;
  }

  if (url.pathname === '/ruy-api/data') {
    const full = ruy.getData();
    const data = wantsClientView ? clientView.simplifyLeads(full.leads, null, { program: false }) : full;
    if (wantsClientView) data.invoices = full.invoices || [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(withBilling(data, ['ruy'])));
    return;
  }

  if (url.pathname === '/jfine-api/data') {
    const full = jfine.getData();
    const data = wantsClientView ? clientView.simplifyLeads(full.leads, null, { program: false }) : full;
    if (wantsClientView) data.invoices = full.invoices || [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(withBilling(data, ['jfine'])));
    return;
  }

  if (url.pathname === '/henningsen-api/data') {
    const full = henningsen.getData();
    const data = wantsClientView ? clientView.simplifyLeads(full.leads, null, { program: false }) : full;
    if (wantsClientView) data.invoices = full.invoices || [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(withBilling(data, ['henningsen'])));
    return;
  }

  // Admin-only, no client view — internal report, same as Walker.
  if (url.pathname === '/b2b-api/data') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(b2b.getData()));
    return;
  }

  // Admin-only (no client view) — a straight port of the Walker PPL/Agency dashboard, each tab
  // keyed the same way its own /api/data?tab= was.
  if (url.pathname === '/walker-api/data') {
    const tab = url.searchParams.get('tab') || 'ca-nw';
    // On-demand, not background-polled (see server bottom) — only fetches/recomputes this one
    // tab's data, and only while someone is actually requesting it.
    walker.ensureTab(tab).catch((err) => console.error('walker ensureTab error:', err.message)).finally(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(withBilling({ tab, rows: walker.getData(tab), updatedAt: walker.getUpdatedAt(tab) }, ['walker'])));
    });
    return;
  }
  if (url.pathname === '/walker-api/campaign-trends') {
    walker.getCampaignTrends()
      .then((days) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ days })); })
      .catch((err) => { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: err.message })); });
    return;
  }
  if (url.pathname === '/walker-api/late-qmva-correlation') {
    walker.getLateQmvaCorrelation()
      .then((weeks) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ weeks })); })
      .catch((err) => { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: err.message })); });
    return;
  }

  // One process serves everything: the leaderboard at the site root, the dashboard under
  // /dashboard/ (login enforced above), and the shared side-panel files under /shared/.
  let root = 'leaderboard-public';
  let rel = url.pathname;
  if (rel === '/leaderboard' || rel === '/leaderboard/') { res.writeHead(301, { Location: '/' }); res.end(); return; }
  if (rel === '/dashboard') { res.writeHead(301, { Location: '/dashboard/' }); res.end(); return; }
  if (rel === '/sasooness') { res.writeHead(301, { Location: '/sasooness/' }); res.end(); return; }
  if (rel === '/km') { res.writeHead(301, { Location: '/km/' }); res.end(); return; }
  if (rel === '/bryan') { res.writeHead(301, { Location: '/bryan/' }); res.end(); return; }
  if (rel === '/ruy') { res.writeHead(301, { Location: '/ruy/' }); res.end(); return; }
  if (rel === '/jfine') { res.writeHead(301, { Location: '/jfine/' }); res.end(); return; }
  if (rel === '/henningsen') { res.writeHead(301, { Location: '/henningsen/' }); res.end(); return; }
  if (rel === '/walker') { res.writeHead(301, { Location: '/walker/' }); res.end(); return; }
  if (rel === '/walker-data') { res.writeHead(301, { Location: '/walker-data/' }); res.end(); return; }
  if (rel === '/b2b') { res.writeHead(301, { Location: '/b2b/' }); res.end(); return; }
  if (rel === '/overview') { res.writeHead(301, { Location: '/overview/' }); res.end(); return; }
  // The old Clients overview page was removed — send old bookmarks to the dashboard.
  if (rel === '/clients' || rel.startsWith('/clients/')) { res.writeHead(301, { Location: '/dashboard/' }); res.end(); return; }
  if (rel.startsWith('/dashboard/')) { root = 'public'; rel = rel.slice('/dashboard'.length); }
  if (rel.startsWith('/walker-data/')) { root = 'walker-data-public'; rel = rel.slice('/walker-data'.length); }
  else if (rel.startsWith('/walker/')) { root = 'walker-public'; rel = rel.slice('/walker'.length); }
  else if (rel.startsWith('/b2b/')) { root = 'b2b-public'; rel = rel.slice('/b2b'.length); }
  else if (rel.startsWith('/overview/')) { root = 'overview-public'; rel = rel.slice('/overview'.length); }
  else if (rel.startsWith('/ruy/') && !wantsClientView) { root = 'ruy-public'; rel = rel.slice('/ruy'.length); }
  else if (rel.startsWith('/jfine/') && !wantsClientView) { root = 'jfine-public'; rel = rel.slice('/jfine'.length); }
  else if (rel.startsWith('/henningsen/') && !wantsClientView) { root = 'henningsen-public'; rel = rel.slice('/henningsen'.length); }
  // A client-role session gets the shared, limited client-view app instead of the internal one
  // admins see at the same URL. Ruy, J Fine, and Henningsen use that same limited app.
  else if (wantsClientView && (rel.startsWith('/sasooness/') || rel.startsWith('/km/') || rel.startsWith('/bryan/') || rel.startsWith('/ruy/') || rel.startsWith('/jfine/') || rel.startsWith('/henningsen/'))) {
    const scope = rel.split('/')[1];
    root = 'client-public'; rel = rel.slice(('/' + scope).length);
  }
  else if (rel.startsWith('/sasooness/')) { root = 'sasooness-public'; rel = rel.slice('/sasooness'.length); }
  else if (rel.startsWith('/km/')) { root = 'km-public'; rel = rel.slice('/km'.length); }
  else if (rel.startsWith('/bryan/')) { root = 'bryan-public'; rel = rel.slice('/bryan'.length); }
  else if (rel.startsWith('/shared/')) { root = 'shared'; rel = rel.slice('/shared'.length); }
  const rootDir = path.join(__dirname, root);
  let filePath = path.join(rootDir, rel === '/' ? 'index.html' : rel);
  if (!filePath.startsWith(rootDir + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  // `rel === '/'` is exactly a page document load (index.html for whichever root was picked
  // above) — never a JS/CSS/image asset or a data poll (those are handled by their own routes
  // earlier and already returned), so this logs every dashboard page visit without flooding
  // the log with every asset request.
  if (session && rel === '/') recordVisit(session.name, pageLabel(url.pathname));
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath);
    // index.html itself must always be revalidated (it's what wires up every other asset below),
    // but nothing here has a cache-busted filename, so a long max-age on JS/CSS risks serving a
    // stale script after the next deploy — short-lived but still cuts refetches when someone
    // bounces between dashboards within the same few minutes. Images/icons change far less often
    // and are safe to hold onto longer.
    // /sasooness/, /km/, /bryan/, /ruy/ and /henningsen/ serve two different apps at the same URLs (internal,
    // or the client view when previewing/logged in as the client), so the browser must never
    // reuse a cached copy there — a cached admin app.js on the client page crashes it, and vice versa.
    const sharedUrl = root === 'client-public' || root === 'sasooness-public' || root === 'km-public' || root === 'bryan-public' || root === 'ruy-public' || root === 'jfine-public' || root === 'henningsen-public';
    const cacheControl = rel === '/' ? 'no-cache'
      : sharedUrl ? 'no-store'
      : (ext === '.png' || ext === '.svg' || ext === '.ico') ? 'public, max-age=86400'
      : 'public, max-age=300';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cacheControl });
    res.end(data);
  });
});

// Each poll is single-flight, and schedulePoll waits until that run finishes before
// arming the next one. Start times are staggered so boot does not open every sheet at once.
// The shared limiter (see poll-schedule.js) keeps at most two of these in flight.
const runLeaderboardPoll = singleFlight(pollAll);
async function pollSasoonessAndSync() {
  // Must await pollAll() before reading getData() — otherwise the sheet sync reads whatever was
  // cached before this poll (empty, on the very first call after a fresh deploy).
  await sasooness.pollAll();
  // Throttled independently (every 5 min, not every 30s poll) inside syncSasoonessSheet itself —
  // Google Sheets write quota wouldn't tolerate a write this often.
  syncSasoonessSheet(sasooness.getData()).catch(() => {});
}
schedulePoll(runLeaderboardPoll, POLL_MS, 0);
overview.start();
schedulePoll(pollSasoonessAndSync, POLL_MS, 10 * 1000);
schedulePoll(() => km.pollAll(), POLL_MS, 20 * 1000);
schedulePoll(() => bryan.pollAll(), POLL_MS, 30 * 1000);
schedulePoll(() => ruy.pollAll(), POLL_MS, 40 * 1000);
schedulePoll(() => jfine.pollAll(), POLL_MS, 45 * 1000);
schedulePoll(() => paOverflow.pollAll(), POLL_MS, 46 * 1000);
schedulePoll(() => henningsen.pollAll(), POLL_MS, 48 * 1000);
schedulePoll(() => b2b.pollAll(), POLL_MS, 50 * 1000);
// Bryan / Ruy / KM / B2B "View in Spreadsheet" exports — each one rewrites itself at most every
// 5 minutes (throttled inside), and waits until its dashboard's first poll (and spend) has landed.
schedulePoll(() => syncClientSheets(), POLL_MS, 60 * 1000);
// Walker is NOT polled on a background timer, unlike every dashboard above — its combined tabs
// (tens of thousands of rows each, held across a dozen-plus caches at once) pushed this process
// past its 512MB heap limit and crash-looped the whole shared server when it ran continuously in
// the background, even with nobody looking at the page. /walker-api/data now fetches/recomputes
// on demand instead (see walker.ensureTab above) — data is only resident in memory while someone
// is actually viewing that tab, and goes stale and gets dropped the moment they leave.

server.listen(PORT, () => {
  console.log(`Creative Dashboard running at http://localhost:${PORT}`);
});
