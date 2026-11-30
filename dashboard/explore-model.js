// What the "Esplora" view shows and exports (spec B5, "Vista Esplora": UI and actions).
// The filtering, grouping and sorting are the Explore engine's (shared/explore.js); this
// module adds what only the view needs: the view options kept in the URL next to the
// filters, the interval of `start` to read from the database, the table rows, the CSV,
// JSON and "testo per LLM" exports, and the overrides of "cambia categoria a tutti". Pure: no chrome.*,
// indexedDB or document (PLAN.md section 1, "Pure logic is separate from chrome.*").

import {
  EXPLORE_HASH,
  GROUP_BY,
  SORT_BY,
  filtersFromHash,
  filtersToHash,
  groupSessions,
  resolveDateRange,
  sessionType,
  sortSessions,
} from '../shared/explore.js';
import { DEFAULT_CATEGORY, overrideKey } from '../background/classifier.js';
import { localDay } from '../shared/utils.js';
import { DEVICE_LABELS, dayBounds, formatClock } from './today-model.js';
import { LLM_CONTEXT_LINES, dayWithWeekday, formatDuration, sessionLine } from '../background/journal.js';

/** How many session rows the view draws at most; the exports always hold every result. */
export const ROWS_SHOWN = 500;

/** Labels of the "tipo" values (shared/explore.js `sessionType`). */
export const TYPE_LABELS = Object.freeze({ pagina: 'Pagina', video: 'Video', short: 'Short', ricerca: 'Ricerca' });

/** Labels of the group-by choices, in menu order. */
export const GROUP_LABELS = Object.freeze({
  nessuno: 'Nessuno (elenco)',
  sito: 'Sito',
  canale: 'Canale',
  giorno: 'Giorno',
  categoria: 'Categoria',
});

/** Labels of the sort keys, in menu order. */
export const SORT_LABELS = Object.freeze({ data: 'Data', durata: 'Durata', nome: 'Nome' });

/** The view options with nothing chosen: plain list, newest first. */
export const DEFAULT_OPTIONS = Object.freeze({ groupBy: 'nessuno', sortBy: 'data', sortDir: 'desc' });

/** Hash parameters of the view options; the filters use the engine's own. */
const OPTION_PARAMS = [
  ['groupBy', 'raggruppa', GROUP_BY],
  ['sortBy', 'ordina', SORT_BY],
  ['sortDir', 'verso', ['asc', 'desc']],
];

function queryOf(hash) {
  const text = String(hash ?? '').replace(/^#/, '');
  const mark = text.indexOf('?');
  const view = mark === -1 ? text : text.slice(0, mark);
  return view === EXPLORE_HASH && mark !== -1 ? new URLSearchParams(text.slice(mark + 1)) : new URLSearchParams();
}

/**
 * The state a `#esplora?...` hash holds: `{ filters, groupBy, sortBy, sortDir }`. Missing
 * or invalid view options fall back to DEFAULT_OPTIONS; the filters are the engine's
 * `filtersFromHash`.
 */
export function parseExploreHash(hash) {
  const params = queryOf(hash);
  const state = { filters: filtersFromHash(hash), ...DEFAULT_OPTIONS };
  for (const [key, param, allowed] of OPTION_PARAMS) {
    const value = params.get(param);
    if (allowed.includes(value)) state[key] = value;
  }
  return state;
}

/**
 * The hash (without '#') for `state`: the engine's filters, then the view options that
 * differ from DEFAULT_OPTIONS, so a plain search stays `esplora?q=...`.
 * `parseExploreHash(exploreHash(s))` deep-equals any complete state `s`.
 */
export function exploreHash({ filters, groupBy, sortBy, sortDir }) {
  const base = filtersToHash(filters);
  const params = new URLSearchParams();
  const options = { groupBy, sortBy, sortDir };
  for (const [key, param] of OPTION_PARAMS) {
    if (options[key] && options[key] !== DEFAULT_OPTIONS[key]) params.set(param, options[key]);
  }
  const extra = params.toString();
  if (!extra) return base;
  return base.includes('?') ? `${base}&${extra}` : `${base}?${extra}`;
}

/**
 * The half-open interval `[lo, hi)` of session `start` times to read from the database
 * (the `start` index) for the filters' date range at `now`. An open end of the range
 * gives -Infinity or Infinity, both valid IndexedDB keys. Sessions are split at midnight,
 * so a day's sessions are the ones starting within it.
 */
export function loadBounds(filters, now = Date.now()) {
  const { from, to } = resolveDateRange(filters, now);
  return {
    lo: from ? dayBounds(from).start : -Infinity,
    hi: to ? dayBounds(to).end : Infinity,
  };
}

/**
 * The results in the order the view shows them: `groups` from the engine, sorted by
 * `sortBy`/`sortDir` (each group's sessions too), and `sessions`, every result in that
 * same order (what the exports hold). With `nessuno` there is one group, or none.
 */
export function arrangeResults(results, { groupBy = 'nessuno', sortBy = 'data', sortDir = 'desc' } = {}) {
  const groups = sortSessions(groupSessions(results, groupBy), sortBy, sortDir).map((group) => ({
    ...group,
    sessions: sortSessions(group.sessions, sortBy, sortDir),
  }));
  return { groups, sessions: groups.flatMap((g) => g.sessions) };
}

/** What a group's header shows for an empty key (a page has no channel, ...). */
export function groupLabel(groupBy, key) {
  if (key) return key;
  return { sito: '(senza sito)', canale: '(senza canale)', giorno: '(senza giorno)', categoria: DEFAULT_CATEGORY }[groupBy] ?? '';
}

/** The page a click opens: the session's URL when it is http(s), else null. */
export function sessionHref(session) {
  const url = typeof session?.url === 'string' ? session.url.trim() : '';
  return /^https?:\/\//i.test(url) ? url : null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** `DD/MM/YYYY` of a `YYYY-MM-DD` day. */
export function formatDay(day) {
  const [y, m, d] = String(day ?? '').split('-');
  return y && m && d ? `${d}/${m}/${y}` : '';
}

/** `YYYY-MM-DD HH:MM:SS`, local time, 24-hour. */
function localDateTime(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${localDay(ms)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function deviceLabel(device) {
  return Object.hasOwn(DEVICE_LABELS, device) ? DEVICE_LABELS[device] : 'Sconosciuto';
}

/** One row of the results table. */
export function resultRow(session) {
  const knownTime = session.timePrecision !== 'day' && Number.isFinite(session.start);
  return {
    id: session.id,
    day: formatDay(session.day),
    time: knownTime ? `${formatClock(session.start)}–${formatClock(session.end)}` : '',
    durationSec: Math.round(session.durationSec ?? 0),
    device: deviceLabel(session.device),
    type: TYPE_LABELS[sessionType(session)],
    category: session.category || DEFAULT_CATEGORY,
    title: session.title || session.search?.query || session.domain || session.url || '',
    where: session.yt?.channel || session.domain || '',
    href: sessionHref(session),
    background: session.mode === 'background_audio',
    estimated: session.estimated === true,
  };
}

// --- Exports ---------------------------------------------------------------------------

/** Columns of the CSV export: header (Italian, what the user sees) and value. */
const CSV_COLUMNS = [
  ['giorno', (s) => s.day ?? ''],
  ['inizio', (s) => localDateTime(s.start)],
  ['fine', (s) => localDateTime(s.end)],
  ['durata_sec', (s) => Math.round(s.durationSec ?? 0)],
  ['dispositivo', (s) => deviceLabel(s.device)],
  ['tipo', (s) => sessionType(s)],
  ['categoria', (s) => s.category || DEFAULT_CATEGORY],
  ['sito', (s) => s.domain ?? ''],
  ['titolo', (s) => s.title ?? ''],
  ['url', (s) => s.url ?? ''],
  ['canale', (s) => s.yt?.channel ?? ''],
  ['ricerca', (s) => s.search?.query ?? ''],
  ['in_sottofondo', (s) => (s.mode === 'background_audio' ? 'sì' : 'no')],
  ['stimata', (s) => (s.estimated === true ? 'sì' : 'no')],
  ['id', (s) => s.id ?? ''],
];

/**
 * One CSV field (RFC 4180): quoted when it holds a comma, a quote or a line break. Text
 * starting with = + - @ or a tab gets a leading apostrophe, so a page title cannot become
 * a spreadsheet formula when the file is opened.
 */
function csvField(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The CSV of `sessions`: one header row, then one row per session, CRLF line ends. */
export function sessionsToCsv(sessions) {
  const lines = [CSV_COLUMNS.map(([name]) => name).join(',')];
  for (const s of sessions) lines.push(CSV_COLUMNS.map(([, valueOf]) => csvField(valueOf(s))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * The JSON export: when it was made, the filters and view options that produced it, the
 * totals shown on top, and the sessions as they are stored.
 */
export function sessionsToJson(sessions, { state, totals, now = Date.now() } = {}) {
  return `${JSON.stringify(
    {
      exportedAt: new Date(now).toISOString(),
      filters: state?.filters ?? null,
      groupBy: state?.groupBy ?? null,
      sortBy: state?.sortBy ?? null,
      sortDir: state?.sortDir ?? null,
      totals: totals ?? null,
      sessions,
    },
    null,
    2,
  )}\n`;
}

/** The filters of `state` in words, for the "testo per LLM" export. */
export function describeFilters(filters, now = Date.now()) {
  const f = { ...filters };
  const parts = [];
  const { from, to } = resolveDateRange(f, now);
  if (from && to) parts.push(from === to ? `giorno ${from}` : `dal ${from} al ${to}`);
  else if (from) parts.push(`dal ${from}`);
  else if (to) parts.push(`fino al ${to}`);
  else parts.push('tutte le date');
  if (f.text) parts.push(`testo "${f.text}"`);
  if (f.device) parts.push(`dispositivo ${DEVICE_LABELS[f.device] ?? f.device}`);
  if (f.type) parts.push(`tipo ${(TYPE_LABELS[f.type] ?? f.type).toLowerCase()}`);
  if (f.category) parts.push(`categoria ${f.category}`);
  if (f.site) parts.push(`sito ${f.site}`);
  if (f.channel) parts.push(`canale ${f.channel}`);
  if (f.hourFrom != null || f.hourTo != null) parts.push(`ore ${f.hourFrom ?? 0}–${f.hourTo ?? 24}`);
  if (f.minDurationSec != null) {
    const sec = f.minDurationSec;
    parts.push(`durata minima ${sec % 60 === 0 ? `${sec / 60} min` : `${sec} s`}`);
  }
  return parts.join(' · ');
}

/**
 * The "testo per LLM" export (spec B5, "Vista Esplora", actions): the two lines of context
 * of the journal copy (spec B6), the filters in words, the totals shown on top, then every
 * result in time order under its day's heading, one line each as in the journal's timeline
 * (`journal.js` `sessionLine`). Results known only to their day close their day.
 */
export function sessionsToLlmText(sessions, { state, totals, now = Date.now() } = {}) {
  const list = sessions ?? [];
  const count = totals?.count ?? list.length;
  const lines = [
    ...LLM_CONTEXT_LINES,
    '',
    '# Risultati di una ricerca in Esplora',
    `Filtri: ${describeFilters(state?.filters ?? {}, now)}`,
    `Trovati: ${count} ${count === 1 ? 'elemento' : 'elementi'}, ${formatDuration(totals?.totalSec ?? 0)} in totale`,
  ];
  const byDay = new Map();
  for (const s of list) {
    if (!byDay.has(s.day)) byDay.set(s.day, []);
    byDay.get(s.day).push(s);
  }
  const dayOnly = (s) => (s.timePrecision === 'day' ? 1 : 0);
  for (const day of [...byDay.keys()].sort()) {
    lines.push('', `## ${dayWithWeekday(day)}`);
    const own = byDay
      .get(day)
      .sort((a, b) => dayOnly(a) - dayOnly(b) || a.start - b.start || String(a.id).localeCompare(String(b.id)));
    for (const s of own) lines.push(`- ${sessionLine(s)}`);
  }
  if (list.length === 0) lines.push('', 'Nessuna sessione corrisponde ai filtri.');
  return `${lines.join('\n')}\n`;
}

/** File name of an export made at `now`: `diario-esplora-YYYY-MM-DD-HHMM.<ext>`. */
export function exportFileName(extension, now = Date.now()) {
  const d = new Date(now);
  return `diario-esplora-${localDay(now)}-${pad2(d.getHours())}${pad2(d.getMinutes())}.${extension}`;
}

// --- "Cambia categoria a tutti" --------------------------------------------------------

/**
 * The overrides that give `category` to every session of `sessions`: one URL override
 * (`url:<normalized URL>`) per distinct page, so exactly those pages change and the rest of
 * their site does not. Sessions without a URL cannot be targeted and are counted in
 * `skipped`. Returns `{ overrides: [{ key, category }], skipped }`.
 */
export function bulkCategoryOverrides(sessions, category) {
  const keys = new Set();
  let skipped = 0;
  for (const s of sessions) {
    const url = typeof s.url === 'string' ? s.url.trim() : '';
    if (!url) {
      skipped += 1;
      continue;
    }
    keys.add(overrideKey('url', url));
  }
  return { overrides: [...keys].map((key) => ({ key, category })), skipped };
}
