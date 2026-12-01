// The daily journal (spec B6, "Diario giornaliero per un LLM"): one day of sessions as
// Markdown an LLM can read, in the layout of the spec's example. Pure: no chrome.*,
// indexedDB, document or network; the caller passes the sessions and the day's summary in
// (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { DEFAULT_CATEGORY } from './sessions.js';
import { computeDaySummary, videoWatchedSec } from './summary.js';
import { localDay, nextLocalMidnight } from '../shared/utils.js';

/** Consecutive sessions on the same site closer than this become one block (spec B6). */
export const MERGE_GAP_MS = 2 * 60 * 1000;

/** Page blocks shorter than this are left out; videos and searches never are (spec B6). */
export const MIN_BLOCK_MS = 60 * 1000;

const WEEKDAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];

const DEVICE_LABELS = { pc: 'PC', phone: 'telefono' };

const DEVICE_ORDER = ['pc', 'phone'];

const BACKGROUND_MODE = 'background_audio';

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** `HH:MM` of the instant `ms`, in local time, 24-hour. */
function clock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function minutesOf(sec) {
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec / 60) : 0;
}

/** `X h YY`, hours always shown: "2 h 10", "0 h 50" (the example's categories and devices). */
export function formatHours(sec) {
  const minutes = minutesOf(sec);
  return `${Math.floor(minutes / 60)} h ${pad2(minutes % 60)}`;
}

/** `N min` under an hour, `X h YY` from an hour on: "20 min", "1 h 28". */
export function formatDuration(sec) {
  const minutes = minutesOf(sec);
  return minutes < 60 ? `${minutes} min` : formatHours(sec);
}

/** The heading's weekday, in Italian, of `YYYY-MM-DD`. */
function weekdayOf(day) {
  const [year, month, date] = day.split('-').map(Number);
  return WEEKDAYS[new Date(year, month - 1, date).getDay()];
}

function deviceLabel(device) {
  return DEVICE_LABELS[device] ?? 'dispositivo sconosciuto';
}

/** A title or channel on one line: a newline inside it would break the Markdown list. */
function oneLine(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isVideo(s) {
  return Boolean(s.yt?.videoId);
}

function isSearch(s) {
  return !isVideo(s) && Boolean(s.search?.query);
}

/** True when the start of `s` is approximate (or known only to the day). */
function isApprox(s) {
  return s.timePrecision != null && s.timePrecision !== 'exact';
}

/** True when the time of `s` is a guess: an estimated duration or an approximate start. */
function isEstimated(s) {
  return s.estimated === true || isApprox(s);
}

/** Only the day is known (a past day's phone video): no time of day can be shown. */
function dayOnly(s) {
  return s.timePrecision === 'day';
}

/** The category that holds the most time of `sessions` (the first one on a tie). */
function mainCategory(sessions) {
  const ms = new Map();
  for (const s of sessions) {
    const category = s.category || DEFAULT_CATEGORY;
    ms.set(category, (ms.get(category) ?? 0) + (s.end - s.start));
  }
  let best = null;
  for (const [category, value] of ms) if (best === null || value > ms.get(best)) best = category;
  return best;
}

/**
 * The page blocks of the day: each device's page sessions (not videos, not searches) in
 * time order, where a session on the same site as the block before it, starting less than
 * MERGE_GAP_MS after that block ends, joins it. Blocks shorter than MIN_BLOCK_MS are dropped.
 */
function pageBlocks(sessions) {
  const blocks = [];
  const byDevice = new Map();
  for (const s of sessions) {
    if (isVideo(s) || isSearch(s)) continue;
    const device = s.device || 'unknown';
    if (!byDevice.has(device)) byDevice.set(device, []);
    byDevice.get(device).push(s);
  }
  for (const [device, own] of byDevice) {
    let current = null;
    for (const s of [...own].sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)))) {
      const domain = s.domain || '';
      if (current && current.domain === domain && s.start - current.end < MERGE_GAP_MS && !dayOnly(s)) {
        current.sessions.push(s);
        current.end = Math.max(current.end, s.end);
      } else {
        current = { kind: 'page', device, domain, start: s.start, end: s.end, sessions: [s] };
        blocks.push(current);
      }
    }
  }
  return blocks
    .map((block) => ({
      ...block,
      ms: block.sessions.reduce((sum, s) => sum + (s.end - s.start), 0),
      estimated: block.sessions.some(isEstimated),
      approx: block.sessions.some(isApprox),
      dayOnly: block.sessions.every(dayOnly),
    }))
    .filter((block) => block.ms >= MIN_BLOCK_MS);
}

/**
 * The time column of a line: `HH:MM–HH:MM`, or one `HH:MM` for a `point`. `~` marks a
 * guess: an approximate start, or, on a range, an end that comes from an estimated duration.
 */
function timeText({ start, end, approx, estimated, dayOnly: onlyDay, point }) {
  if (onlyDay) return 'ora non nota';
  const text = point ? clock(start) : `${clock(start)}–${clock(end)}`;
  return approx || (!point && estimated) ? `~${text}` : text;
}

function pageLine(block) {
  const time = timeText(block);
  const duration = formatDuration(block.ms / 1000);
  const site = block.domain || 'sito sconosciuto';
  const durationText = block.estimated ? `(${duration}, stimato)` : `(${duration})`;
  return `${time} · ${deviceLabel(block.device)} · ${mainCategory(block.sessions)} · ${site} ${durationText}`;
}

function videoLine(s, opened = 1) {
  const yt = s.yt;
  const measured = Number.isFinite(yt.watchedSec);
  const time = timeText({
    start: s.start,
    end: s.end,
    approx: isApprox(s),
    estimated: isEstimated(s),
    dayOnly: dayOnly(s),
    point: !measured,
  });
  const title = oneLine(s.title) || 'senza titolo';
  const channel = oneLine(yt.channel);
  let text = `${time} · ${deviceLabel(s.device)} · ${yt.isShort ? 'YouTube Shorts' : 'YouTube'} · "${title}"`;
  if (channel) text += ` — ${channel}`;
  if (measured) {
    const total = Number.isFinite(yt.videoDurationSec) && yt.videoDurationSec > 0 ? yt.videoDurationSec : null;
    if (total !== null && total < 60) text += ` · guardati ${Math.round(yt.watchedSec)} su ${Math.round(total)} s`;
    else if (total !== null) text += ` · guardati ${minutesOf(yt.watchedSec)} su ${minutesOf(total)} min`;
    else text += ` · guardati ${minutesOf(yt.watchedSec)} min`;
    if (isEstimated(s)) text += ' (stimato)';
  } else {
    text += opened > 1 ? ` (durata non misurata, aperto ${opened} volte)` : ' (durata non misurata)';
  }
  if (s.mode === BACKGROUND_MODE) text += ' · in sottofondo';
  return text;
}

/**
 * The video sessions to list, each `{ session, opened }`: an unmeasured video opened again on
 * the same device less than MERGE_GAP_MS after its previous opening ended (a reload, the
 * history's repeated visits) joins it, so the line says how many times it was opened instead
 * of repeating itself. Measured videos and videos known only to their day are never joined.
 */
function videoEntries(sessions) {
  const entries = [];
  const open = new Map();
  const videos = sessions.filter(isVideo).sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));
  for (const s of videos) {
    const joinable = !Number.isFinite(s.yt.watchedSec) && !dayOnly(s);
    const key = `${s.device || 'unknown'}|${s.yt.videoId}`;
    const current = joinable ? open.get(key) : undefined;
    if (current && s.start - current.end < MERGE_GAP_MS) {
      current.opened += 1;
      current.end = Math.max(current.end, s.end);
      continue;
    }
    const entry = { session: s, opened: 1, end: s.end };
    entries.push(entry);
    if (joinable) open.set(key, entry);
  }
  return entries;
}

function searchLine(s) {
  const time = timeText({ start: s.start, approx: isApprox(s), dayOnly: dayOnly(s), point: true });
  const where = s.search.engine === 'youtube' ? ' su YouTube' : '';
  return `${time} · ${deviceLabel(s.device)} · ${s.category || DEFAULT_CATEGORY} · ricerca${where}: "${oneLine(s.search.query)}"`;
}

/** The timeline's lines, in time order; lines known only to the day come last. */
function timelineLines(sessions) {
  const entries = pageBlocks(sessions).map((block) => ({
    start: block.start,
    dayOnly: block.dayOnly,
    key: `p${block.device}${block.domain}`,
    text: pageLine(block),
  }));
  for (const { session: s, opened } of videoEntries(sessions)) {
    entries.push({ start: s.start, dayOnly: dayOnly(s), key: `v${s.id}`, text: videoLine(s, opened) });
  }
  for (const s of sessions) {
    if (!isVideo(s) && isSearch(s)) entries.push({ start: s.start, dayOnly: dayOnly(s), key: `s${s.id}`, text: searchLine(s) });
  }
  entries.sort((a, b) => a.dayOnly - b.dayOnly || a.start - b.start || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return entries.map((entry) => entry.text);
}

/**
 * The searches of the day, in time order: one line per search, a search repeated on the
 * same device less than MERGE_GAP_MS after the previous one (the results page opened
 * again) is listed once.
 */
function searchLines(sessions) {
  const searches = sessions.filter(isSearch).sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));
  const lines = [];
  const lastEnd = new Map();
  for (const s of searches) {
    const query = oneLine(s.search.query);
    const key = `${s.device}|${s.search.engine}|${query}`;
    const previous = lastEnd.get(key);
    lastEnd.set(key, Math.max(previous ?? s.end, s.end));
    if (previous !== undefined && s.start - previous < MERGE_GAP_MS) continue;
    const where = s.search.engine === 'youtube' ? ' su YouTube' : '';
    const details = [timeText({ start: s.start, approx: isApprox(s), dayOnly: dayOnly(s), point: true })];
    if (s.device !== 'pc') details.push(deviceLabel(s.device));
    lines.push(`"${query}"${where} (${details.join(', ')})`);
  }
  return lines;
}

function totalsLine(summary, sessions) {
  const parts = [];
  const devices = Object.keys(summary.byDevice ?? {}).sort((a, b) => {
    const ia = DEVICE_ORDER.indexOf(a);
    const ib = DEVICE_ORDER.indexOf(b);
    return (ia < 0 ? DEVICE_ORDER.length : ia) - (ib < 0 ? DEVICE_ORDER.length : ib) || (a < b ? -1 : 1);
  });
  for (const device of devices) {
    const sec = summary.byDevice[device];
    if (minutesOf(sec) === 0) continue;
    const estimated = sessions.some((s) => (s.device || 'unknown') === device && isEstimated(s));
    parts.push(
      estimated ? `${deviceLabel(device)} ~${formatHours(sec)} (stimato)` : `${deviceLabel(device)} ${formatHours(sec)}`,
    );
  }
  const total = formatDuration(summary.totalSec);
  const totalText = minutesOf(summary.totalSec) >= 60 ? `${total} min` : total;
  return `Totale online: ${[totalText, ...parts].join(' · ')}`;
}

function categoriesLine(summary) {
  const entries = Object.entries(summary.byCategory ?? {})
    .filter(([, sec]) => minutesOf(sec) > 0)
    .sort(([ka, a], [kb, b]) => b - a || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([category, sec]) => `${category} ${formatHours(sec)}`);
  return `Per categoria: ${entries.length ? entries.join(' · ') : 'nessuna'}`;
}

function youtubeLine(summary, sessions) {
  const yt = summary.youtube ?? {};
  const videos = (yt.videos ?? 0) + (yt.shorts ?? 0);
  if (videos === 0) return 'YouTube: nessun video';
  let text = `YouTube: ${videos} video`;
  if (yt.shorts > 0) text += ` (${yt.shorts} ${yt.shorts === 1 ? 'Short' : 'Shorts'})`;
  text += `, ${formatDuration(yt.watchedSec)} guardati`;
  // An unmeasured video counts its estimated length (videoWatchedSec): say how much.
  const estimatedSec = sessions.filter((s) => s.yt?.videoId && isEstimated(s)).reduce((sum, s) => sum + videoWatchedSec(s), 0);
  if (minutesOf(estimatedSec) > 0) text += ` (di cui ~${formatDuration(estimatedSec)} stimati)`;
  if (minutesOf(yt.backgroundSec) > 0) text += `, ${formatDuration(yt.backgroundSec)} in sottofondo`;
  return text;
}

function notesLines(summary) {
  if (!summary.firstActivity) return ['Nessuna attività registrata'];
  return [`Prima attività ${summary.firstActivity}, ultima ${summary.lastActivity}`];
}

function list(lines, empty) {
  return (lines.length ? lines : [empty]).map((line) => `- ${line}`);
}

/**
 * The journal of `day` (`YYYY-MM-DD`) as Markdown, laid out as the spec's example (B6):
 * the heading with the Italian weekday, the totals lines from `summary` (the day's
 * computeDaySummary result; computed from `sessions` when missing), `## Timeline`,
 * `## Ricerche` and `## Note`. Sessions of other days are ignored.
 *
 * Timeline: page sessions of one device on the same site, each starting less than
 * 2 minutes after the block before it ends, are one block, `start–end · device · category ·
 * site (duration)`; blocks under a minute are left out. Every video and every search has
 * its own line, whatever its length. Estimates are always marked: `~` on the time of an
 * estimated or approximate session, "(stimato)" on its duration, "(durata non misurata)"
 * on a video without a measured watch time, "ora non nota" when only the day is known.
 * Ends with a newline.
 */
export function buildJournal(day, sessions, summary) {
  const own = (sessions ?? []).filter(
    (s) => s?.day === day && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end >= s.start,
  );
  const sum = summary ?? computeDaySummary(day, own);
  const lines = [
    `# Diario ${day} (${weekdayOf(day)})`,
    totalsLine(sum, own),
    categoriesLine(sum),
    youtubeLine(sum, own),
    '',
    '## Timeline',
    ...list(timelineLines(own), 'nessuna attività'),
    '',
    '## Ricerche',
    ...list(searchLines(own), 'nessuna'),
    '',
    '## Note',
    ...notesLines(sum).map((line) => `- ${line}`),
  ];
  return `${lines.join('\n')}\n`;
}

// --- When journals are built, and what is copied for an LLM (spec B6, "Quando" and
// "Esportazione") ---------------------------------------------------------------------

/** The two lines of context put before journals copied for an LLM (spec B6). */
export const LLM_CONTEXT_LINES = Object.freeze([
  "Questi sono i dati della mia attività online (PC e telefono, YouTube compreso), registrati sul mio computer dall'estensione Diario Attività; gli orari sono nel formato 24 ore.",
  'Le stime sono sempre indicate: "~" davanti a un orario e "(stimato)" dopo una durata segnano valori stimati (il telefono non misura quanto resto su una pagina), "(durata non misurata)" un video di cui so solo che è stato aperto, "ora non nota" un\'attività di cui si conosce solo il giorno.',
]);

/** `YYYY-MM-DD (weekday)`, the day as the journal's heading writes it. */
export function dayWithWeekday(day) {
  return `${day} (${weekdayOf(day)})`;
}

/** Local midnight at the start of `day` (`YYYY-MM-DD`). */
function dayStart(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date).getTime();
}

/** The next local 00:05 strictly after `now`: when yesterday's journal is built (spec B6). */
export function nextJournalBuildTime(now) {
  const d = new Date(now);
  const todayAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 5).getTime();
  return todayAt > now ? todayAt : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 5).getTime();
}

/** `YYYY-MM-DD` of the day before the one containing `now`. */
export function previousDay(now) {
  const d = new Date(now);
  return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).getTime());
}

/**
 * True when `journal` (a `journals` row, `{ day, text, builtAt }`) holds the whole of `day`:
 * it was built after the day ended. A journal built during its day (today's, on request)
 * lacks the rest of the day and is built again.
 */
export function journalIsComplete(journal, day) {
  return (
    typeof journal?.text === 'string' && Number.isFinite(journal.builtAt) && journal.builtAt >= nextLocalMidnight(dayStart(day))
  );
}

/**
 * The days the start-up catch-up builds (spec B6, "all'avvio si generano i giorni mancanti"):
 * among `sessionDays` (the days that have data), those before `today` without a complete
 * journal among `journals`, oldest first. Today's is built only on request.
 */
export function journalDaysToBuild(sessionDays, journals, today) {
  const stored = new Map((journals ?? []).map((journal) => [journal.day, journal]));
  return [...new Set(sessionDays ?? [])].filter((day) => day < today && !journalIsComplete(stored.get(day), day)).sort();
}

/** The `journals` row of `day`, built at `builtAt` from the day's sessions and summary. */
export function journalRecord(day, sessions, summary, builtAt) {
  return { day, text: buildJournal(day, sessions, summary), builtAt };
}

/** Journals (Markdown texts, oldest first) one after the other, as the `.md` export holds them. */
export function concatJournals(texts) {
  return texts.join('\n');
}

/** What "Copia per LLM" copies: the two lines of context, then the journals (spec B6). */
export function llmText(texts) {
  return `${LLM_CONTEXT_LINES.join('\n')}\n\n${concatJournals(texts)}`;
}

/**
 * One session as a line of the journal's timeline, without merging or leaving anything
 * out: what the "testo per LLM" export of Esplora lists. Videos and searches read as in the
 * journal; a page adds its title: `HH:MM–HH:MM · device · category · site — "title" (N min)`.
 */
export function sessionLine(s) {
  if (isVideo(s)) return videoLine(s);
  if (isSearch(s)) return searchLine(s);
  const estimated = isEstimated(s);
  const time = timeText({ start: s.start, end: s.end, approx: isApprox(s), estimated, dayOnly: dayOnly(s) });
  const sec = Number.isFinite(s.durationSec) ? s.durationSec : (s.end - s.start) / 1000;
  const duration = sec < 60 ? `${Math.max(0, Math.round(sec))} s` : formatDuration(sec);
  let text = `${time} · ${deviceLabel(s.device)} · ${s.category || DEFAULT_CATEGORY} · ${s.domain || 'sito sconosciuto'}`;
  const title = oneLine(s.title);
  if (title) text += ` — "${title}"`;
  return `${text} (${estimated ? `${duration}, stimato` : duration})`;
}
