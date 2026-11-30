// The Explore engine (spec B5, "Vista Esplora"): filters, groups and sorts sessions in
// memory, and turns the filters into the `#esplora?...` part of the dashboard URL and back.
// Pure: no chrome.*, indexedDB or DOM; the caller passes the sessions and `now` in
// (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { localDay } from './utils.js';

/** Session types the "tipo" filter knows. */
export const SESSION_TYPES = Object.freeze(['pagina', 'video', 'short', 'ricerca']);

/** Relative date ranges of the "intervallo di date" filter. */
export const PERIODS = Object.freeze(['oggi', 'ieri', '7giorni', '30giorni']);

/** Group-by choices: `nessuno` is the plain session list, as one group. */
export const GROUP_BY = Object.freeze(['nessuno', 'sito', 'canale', 'giorno', 'categoria']);

/** Sort keys: date (start), duration, name. */
export const SORT_BY = Object.freeze(['data', 'durata', 'nome']);

/**
 * The filters with nothing selected. Every filter is null when unset:
 * - `text`: words searched, case-insensitive, in title, URL, domain, channel and search
 *   query; every word must appear (in any of those fields).
 * - `period`: one of PERIODS, relative to `now`; when null, `from` / `to` (`YYYY-MM-DD`,
 *   inclusive, either may be null) give a custom range.
 * - `device`: 'pc' | 'phone' | 'unknown'.
 * - `type`: one of SESSION_TYPES (see `sessionType`).
 * - `category`: exact category name.
 * - `site`: a domain; its subdomains match too.
 * - `channel`: a YouTube channel name, case-insensitive.
 * - `hourFrom` (0-23) / `hourTo` (1-24): local hour of the session's start, `hourFrom`
 *   included, `hourTo` excluded; `hourFrom` >= `hourTo` wraps past midnight (22-2).
 * - `minDurationSec`: sessions shorter than this are left out.
 */
export function defaultFilters() {
  return {
    text: null,
    period: null,
    from: null,
    to: null,
    device: null,
    type: null,
    category: null,
    site: null,
    channel: null,
    hourFrom: null,
    hourTo: null,
    minDurationSec: null,
  };
}

/**
 * What a session is, for the "tipo" filter: 'ricerca' for a search results page,
 * 'short' and 'video' for YouTube Shorts and videos, 'pagina' for everything else.
 */
export function sessionType(session) {
  if (session.search?.query) return 'ricerca';
  if (session.yt) return session.yt.isShort ? 'short' : 'video';
  return 'pagina';
}

/** `YYYY-MM-DD` of the local day `offset` days from the one containing `now`. */
function dayOffset(now, offset) {
  const d = new Date(now);
  return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime());
}

/**
 * The inclusive day range `{ from, to }` (`YYYY-MM-DD` or null for an open end) the
 * filters select at the instant `now`. The caller can use it to load only those days.
 */
export function resolveDateRange(filters, now = Date.now()) {
  switch (filters.period) {
    case 'oggi':
      return { from: dayOffset(now, 0), to: dayOffset(now, 0) };
    case 'ieri':
      return { from: dayOffset(now, -1), to: dayOffset(now, -1) };
    case '7giorni':
      return { from: dayOffset(now, -6), to: dayOffset(now, 0) };
    case '30giorni':
      return { from: dayOffset(now, -29), to: dayOffset(now, 0) };
    default:
      return { from: filters.from ?? null, to: filters.to ?? null };
  }
}

function lower(value) {
  return typeof value === 'string' ? value.toLowerCase() : '';
}

function bareSite(site) {
  return lower(site).trim().replace(/^www\./, '');
}

/** One predicate per active filter, so an unset filter costs nothing per session. */
function buildPredicates(filters, now) {
  const tests = [];
  const words = lower(filters.text).split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    tests.push((s) => {
      const haystack = [s.title, s.url, s.domain, s.yt?.channel, s.search?.query].map(lower).join('\n');
      return words.every((w) => haystack.includes(w));
    });
  }
  const { from, to } = resolveDateRange(filters, now);
  if (from) tests.push((s) => s.day >= from);
  if (to) tests.push((s) => s.day <= to);
  if (filters.device) tests.push((s) => s.device === filters.device);
  if (filters.type) tests.push((s) => sessionType(s) === filters.type);
  if (filters.category) tests.push((s) => s.category === filters.category);
  const site = bareSite(filters.site);
  if (site) {
    const suffix = `.${site}`;
    tests.push((s) => {
      const domain = lower(s.domain);
      return domain === site || domain.endsWith(suffix);
    });
  }
  const channel = lower(filters.channel).trim();
  if (channel) tests.push((s) => lower(s.yt?.channel).trim() === channel);
  if (filters.hourFrom != null || filters.hourTo != null) {
    const start = filters.hourFrom ?? 0;
    const end = filters.hourTo ?? 24;
    const inWindow = start < end ? (h) => h >= start && h < end : (h) => h >= start || h < end;
    // A session known only to the day (timePrecision 'day') has no hour to test.
    tests.push((s) => s.timePrecision !== 'day' && inWindow(new Date(s.start).getHours()));
  }
  if (filters.minDurationSec != null) tests.push((s) => (s.durationSec ?? 0) >= filters.minDurationSec);
  return tests;
}

/**
 * The sessions that pass every filter (see `defaultFilters`), in their input order.
 * Missing keys in `filters` count as unset. `now` resolves the relative periods.
 */
export function filterSessions(sessions, filters = {}, { now = Date.now() } = {}) {
  const tests = buildPredicates({ ...defaultFilters(), ...filters }, now);
  if (tests.length === 0) return [...sessions];
  return sessions.filter((s) => tests.every((test) => test(s)));
}

/**
 * Seconds covered by `sessions`, each moment counted once per device: a video playing in
 * the background next to the page in front is two overlapping sessions (PLAN.md
 * invariant 11), and their shared time must not count twice.
 */
function coveredSec(sessions) {
  const byDevice = new Map();
  for (const s of sessions) {
    if (!(s.end > s.start)) continue;
    const key = s.device ?? '';
    if (!byDevice.has(key)) byDevice.set(key, []);
    byDevice.get(key).push(s);
  }
  let ms = 0;
  for (const list of byDevice.values()) {
    list.sort((a, b) => a.start - b.start);
    let runStart = list[0].start;
    let runEnd = list[0].end;
    for (const s of list) {
      if (s.start > runEnd) {
        ms += runEnd - runStart;
        runStart = s.start;
        runEnd = s.end;
      } else if (s.end > runEnd) runEnd = s.end;
    }
    ms += runEnd - runStart;
  }
  return Math.round(ms / 1000);
}

/**
 * `{ totalSec, count }` of a list of sessions: what the top of the results shows. Overlapping
 * time on one device counts once (see `coveredSec`).
 */
export function totalsOf(sessions) {
  return { totalSec: coveredSec(sessions), count: sessions.length };
}

const GROUP_KEY = {
  nessuno: () => '',
  sito: (s) => s.domain ?? '',
  canale: (s) => s.yt?.channel ?? '',
  giorno: (s) => s.day ?? '',
  categoria: (s) => s.category ?? '',
};

/**
 * Groups `sessions` by one of GROUP_BY. Each group is `{ key, totalSec, count, sessions }`;
 * `key` is '' for sessions without that field (a page has no channel). `nessuno` gives one
 * group holding every session (none for an empty list). Groups are ordered by total time,
 * longest first, then by key; sessions keep their input order inside a group.
 */
export function groupSessions(sessions, by = 'nessuno') {
  const keyOf = GROUP_KEY[by];
  if (!keyOf) throw new Error(`unknown group-by: ${by}`);
  const groups = new Map();
  for (const s of sessions) {
    const key = keyOf(s);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  return [...groups]
    .map(([key, list]) => ({ key, ...totalsOf(list), sessions: list }))
    .sort((a, b) => b.totalSec - a.totalSec || compareText(a.key, b.key));
}

const collator = new Intl.Collator('it', { sensitivity: 'base', numeric: true });

function compareText(a, b) {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function isGroup(item) {
  return Array.isArray(item.sessions);
}

function dateOf(item) {
  if (isGroup(item)) return item.sessions.reduce((max, s) => Math.max(max, s.start), -Infinity);
  return item.start;
}

function durationOf(item) {
  return isGroup(item) ? item.totalSec : (item.durationSec ?? 0);
}

function nameOf(item) {
  if (isGroup(item)) return item.key;
  return item.title || item.domain || item.url || '';
}

const SORT_VALUE = {
  data: (a, b) => dateOf(a) - dateOf(b),
  durata: (a, b) => durationOf(a) - durationOf(b),
  nome: (a, b) => collator.compare(nameOf(a), nameOf(b)),
};

function idOf(item) {
  return String(isGroup(item) ? item.key : (item.id ?? ''));
}

/**
 * A sorted copy of `list`, sessions or groups from `groupSessions`, by one of SORT_BY:
 * `data` (a session's start; a group's latest start), `durata` (`durationSec`; a group's
 * `totalSec`), `nome` (title, else domain, else URL; a group's key), in Italian collation,
 * case-insensitive. `dir` is 'asc' or 'desc'. Ties fall back to the start time, newest
 * first, and then to the id, so the order never depends on the input order.
 */
export function sortSessions(list, by = 'data', dir = 'desc') {
  const compare = SORT_VALUE[by];
  if (!compare) throw new Error(`unknown sort: ${by}`);
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort(
    (a, b) => {
      const ida = idOf(a);
      const idb = idOf(b);
      return sign * compare(a, b) || dateOf(b) - dateOf(a) || (ida < idb ? -1 : ida > idb ? 1 : 0);
    },
  );
}

// --- URL hash ------------------------------------------------------------------------

/** The view's name in the dashboard hash: `dashboard.html#esplora?...`. */
export const EXPLORE_HASH = 'esplora';

/** Filter key → hash parameter, in the order they are written. */
const HASH_PARAMS = [
  ['text', 'q', 'text'],
  ['period', 'periodo', PERIODS],
  ['from', 'dal', 'day'],
  ['to', 'al', 'day'],
  ['device', 'dispositivo', ['pc', 'phone', 'unknown']],
  ['type', 'tipo', SESSION_TYPES],
  ['category', 'categoria', 'text'],
  ['site', 'sito', 'text'],
  ['channel', 'canale', 'text'],
  ['hourFrom', 'dalle', [0, 23]],
  ['hourTo', 'alle', [1, 24]],
  ['minDurationSec', 'durata', [0, Infinity]],
];

/**
 * The hash for `filters`, without the leading '#': `esplora` alone when nothing is set,
 * else `esplora?q=...&tipo=...`. Unset (null) filters are left out.
 */
export function filtersToHash(filters) {
  const params = new URLSearchParams();
  for (const [key, param] of HASH_PARAMS) {
    const value = filters?.[key];
    if (value != null && value !== '') params.set(param, String(value));
  }
  const query = params.toString();
  return query ? `${EXPLORE_HASH}?${query}` : EXPLORE_HASH;
}

function parseValue(raw, kind) {
  if (kind === 'text') return raw === '' ? null : raw;
  if (kind === 'day') return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  if (typeof kind[0] === 'number') {
    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    const n = Number(raw);
    return n >= kind[0] && n <= kind[1] ? n : null;
  }
  return kind.includes(raw) ? raw : null;
}

/**
 * The filters a hash holds (with or without the leading '#'), as a complete filters
 * object: anything missing or not valid is null. A hash of another view gives the
 * default filters. `filtersFromHash(filtersToHash(f))` deep-equals any complete `f`.
 */
export function filtersFromHash(hash) {
  const filters = defaultFilters();
  const text = String(hash ?? '').replace(/^#/, '');
  const mark = text.indexOf('?');
  const view = mark === -1 ? text : text.slice(0, mark);
  if (view !== EXPLORE_HASH || mark === -1) return filters;
  const params = new URLSearchParams(text.slice(mark + 1));
  for (const [key, param, kind] of HASH_PARAMS) {
    if (params.has(param)) filters[key] = parseValue(params.get(param), kind);
  }
  return filters;
}
