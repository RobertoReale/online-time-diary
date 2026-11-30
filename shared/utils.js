// Pure helpers shared by the service worker, the dashboard and the tests.
// Nothing here touches chrome.*, indexedDB, document or the network; see PLAN.md
// section 1, "Pure logic is separate from chrome.*".

/** Query parameters that only track where a click came from (spec, "Normalizzazione"). */
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'si', 'feature', 'pp']);

function isTrackingParam(name) {
  const key = name.toLowerCase();
  return key.startsWith('utm_') || TRACKING_PARAMS.has(key);
}

/** `new URL(url)`, or null when the string is not a URL. */
function parseUrl(url) {
  if (typeof url !== 'string' || url === '') return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function bareHost(hostname) {
  return hostname.toLowerCase().replace(/^www\./, '');
}

function isYouTubeHost(hostname) {
  const host = bareHost(hostname);
  return host === 'youtube.com' || host === 'm.youtube.com';
}

/** google.com, google.it, google.co.uk, ... with or without www. */
function isGoogleHost(hostname) {
  return /^google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(bareHost(hostname));
}

/** The video id of a `/shorts/<id>` path, or null. */
function shortsId(pathname) {
  const match = /^\/shorts\/([^/]+)/.exec(pathname);
  return match ? match[1] : null;
}

/**
 * The URL as it is stored: no fragment, no tracking parameters. YouTube keeps only `v` on
 * `/watch` and only the id on `/shorts/<id>`; a Google search keeps only `q`. With
 * `domainOnly` the result is `https://<host>/`. A string that is not a URL is returned
 * unchanged.
 */
export function normalizeUrl(url, { domainOnly = false } = {}) {
  const parsed = parseUrl(url);
  if (!parsed) return url;
  if (domainOnly) return `https://${parsed.host}/`;
  parsed.hash = '';
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return parsed.href;

  if (isYouTubeHost(parsed.hostname)) {
    if (parsed.pathname === '/watch') {
      return keepOnly(parsed, ['v']);
    }
    const id = shortsId(parsed.pathname);
    if (id) {
      parsed.pathname = `/shorts/${id}`;
      parsed.search = '';
      return parsed.href;
    }
  }
  if (isGoogleHost(parsed.hostname) && parsed.pathname === '/search') {
    return keepOnly(parsed, ['q']);
  }

  // Deleting re-serializes the query, so touch it only when there is something to drop:
  // an untouched URL keeps its original encoding.
  const tracking = [...new Set(parsed.searchParams.keys())].filter(isTrackingParam);
  for (const name of tracking) parsed.searchParams.delete(name);
  return parsed.href;
}

function keepOnly(parsed, keep) {
  const kept = new URLSearchParams();
  for (const name of keep) {
    const value = parsed.searchParams.get(name);
    if (value !== null) kept.set(name, value);
  }
  parsed.search = kept.toString();
  return parsed.href;
}

/** Host without a leading `www.`, lower case; '' when the string is not a URL. */
export function domainOf(url) {
  const parsed = parseUrl(url);
  return parsed ? bareHost(parsed.hostname) : '';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD` of the instant `ms`, in local time. */
export function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Local midnight at the start of the day containing `ms`. */
export function startOfLocalDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Local midnight at the end of the day containing `ms` (the next day's start). */
export function nextLocalMidnight(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

const IGNORED_PREFIXES = ['chrome://', 'chrome-extension://', 'chrome-search://', 'about:'];

/**
 * True for pages that are never tracked (spec B1, "Da ignorare"): Chrome's own pages
 * (the new-tab page included), extension pages, `about:` and, unless `ignoreFile` is
 * false, `file://`. A missing or empty URL is ignored too: there is nothing to record.
 */
export function isIgnoredUrl(url, { ignoreFile = true } = {}) {
  if (typeof url !== 'string' || url === '') return true;
  const lower = url.toLowerCase();
  if (IGNORED_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  if (ignoreFile && lower.startsWith('file://')) return true;
  return false;
}

/**
 * `{ engine, query }` for a results page of a recognised search engine (spec B1,
 * "Ricerche"), or null. Engines: 'google', 'youtube', 'bing', 'duckduckgo', 'ecosia'.
 */
export function extractSearch(url) {
  const parsed = parseUrl(url);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null;
  const host = bareHost(parsed.hostname);
  const path = parsed.pathname;
  let engine = null;
  let param = 'q';
  if (isGoogleHost(host) && path === '/search') engine = 'google';
  else if (isYouTubeHost(host) && path === '/results') {
    engine = 'youtube';
    param = 'search_query';
  } else if (host === 'bing.com' && path === '/search') engine = 'bing';
  else if (host === 'duckduckgo.com') engine = 'duckduckgo';
  else if (host === 'ecosia.org' && path === '/search') engine = 'ecosia';
  if (!engine) return null;
  const query = (parsed.searchParams.get(param) ?? '').trim();
  return query ? { engine, query } : null;
}

/**
 * What kind of YouTube page `url` is, or null for a URL outside YouTube.
 * `videoId` is set for 'watch' and 'shorts', `query` for 'search'; otherwise null.
 */
export function youtubePageInfo(url) {
  const parsed = parseUrl(url);
  if (!parsed || !isYouTubeHost(parsed.hostname)) return null;
  const path = parsed.pathname;
  const info = { kind: 'other', videoId: null, query: null };
  if (path === '/watch') {
    const v = parsed.searchParams.get('v');
    if (v) {
      info.kind = 'watch';
      info.videoId = v;
    }
  } else if (shortsId(path)) {
    info.kind = 'shorts';
    info.videoId = shortsId(path);
  } else if (path === '/' || path === '') {
    info.kind = 'home';
  } else if (path === '/results') {
    info.kind = 'search';
    info.query = (parsed.searchParams.get('search_query') ?? '').trim();
  } else if (/^\/(@[^/]+|(channel|c|user)\/[^/]+)/.test(path)) {
    info.kind = 'channel';
  }
  return info;
}

/**
 * The readable title of a YouTube home or search page (spec B1): exactly
 * "YouTube · home" and "YouTube · ricerca: <testo>". Null for the other kinds: a channel
 * page keeps its tab title (it already names the channel), and videos are titled by the
 * content script (B2).
 */
export function youtubeTitle(info) {
  if (info?.kind === 'home') return 'YouTube · home';
  if (info?.kind === 'search') return `YouTube · ricerca: ${info.query ?? ''}`;
  return null;
}

/** A new session id (invariant 9). */
export function newId() {
  return crypto.randomUUID();
}

/**
 * A 64-bit hash of `text` as 16 lowercase hex digits: the same text gives the same hash
 * on every run and every machine, so ids built from it are stable (PLAN.md invariant 9;
 * the Takeout import's `takeout-<hash>` ids, task M9.3). Two 32-bit multiplicative hashes
 * of the UTF-16 code units (the cyrb53 mix), mixed together at the end; 64 bits keep
 * collisions unlikely among millions of records. Not a cryptographic hash.
 */
export function hashString(text) {
  const value = String(text);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(h2) + hex(h1);
}
