// What the "Diario" view shows and exports (spec B5, row "Diario"; B6, "Esportazione"): the
// days of a period, which journals must be built before showing or copying them, the
// status line under the journal, the export file names and the JSON export. Pure: no
// chrome.*, indexedDB or document (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { journalIsComplete } from '../background/journal.js';
import { localDay } from '../shared/utils.js';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** True for a `YYYY-MM-DD` that names a real day. */
export function isDay(value) {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false;
  const [year, month, date] = value.split('-').map(Number);
  return localDay(new Date(year, month - 1, date).getTime()) === value;
}

/** The day `offset` days after `day` (`YYYY-MM-DD`; negative goes back). */
export function shiftDay(day, offset) {
  const [year, month, date] = day.split('-').map(Number);
  return localDay(new Date(year, month - 1, date + offset).getTime());
}

/** `{ from, to }` with `from` never after `to`: the two ends swapped when given reversed. */
export function orderedRange(from, to) {
  return from <= to ? { from, to } : { from: to, to: from };
}

/** Every day from `from` to `to`, both included, oldest first. */
export function daysInRange(from, to) {
  const range = orderedRange(from, to);
  const days = [];
  for (let day = range.from; day <= range.to; day = shiftDay(day, 1)) days.push(day);
  return days;
}

/**
 * What to do for each day of a period before its journals are shown, copied or exported:
 * `stored` journals (`{ day, text, builtAt }`) are used as they are when complete; a day
 * that has data (`dataDays`) and no complete journal is built now (`build`); a day with
 * neither is left out. Returns `[{ day, action: 'use' | 'build', journal }]`, oldest first.
 * Today's journal is never complete, so it is built again each time it is asked for.
 */
export function journalPlan(days, stored, dataDays) {
  const byDay = new Map((stored ?? []).map((journal) => [journal.day, journal]));
  const withData = new Set(dataDays ?? []);
  const plan = [];
  for (const day of days) {
    const journal = byDay.get(day);
    if (journalIsComplete(journal, day)) plan.push({ day, action: 'use', journal });
    else if (withData.has(day)) plan.push({ day, action: 'build', journal: journal ?? null });
    else if (journal) plan.push({ day, action: 'use', journal });
  }
  return plan;
}

/** `HH:MM` of `ms`, local time. */
function clock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** The line under the journal: when it was built, and whether the day was over by then. */
export function journalStatusText(journal, day) {
  if (!journal) return '';
  const builtDay = localDay(journal.builtAt);
  const when = builtDay === day ? `alle ${clock(journal.builtAt)}` : `il ${builtDay} alle ${clock(journal.builtAt)}`;
  return journalIsComplete(journal, day) ? `Generato ${when}` : `Provvisorio: generato ${when}, a giornata non finita`;
}

/** Name of an export of `from`–`to`: `diario-YYYY-MM-DD.<ext>`, or `diario-<from>_<to>.<ext>`. */
export function journalFileName(from, to, extension) {
  const range = orderedRange(from, to);
  const span = range.from === range.to ? range.from : `${range.from}_${range.to}`;
  return `diario-${span}.${extension}`;
}

/**
 * The `.json` export (spec B6): the raw sessions and summaries of the days `from`–`to`, as
 * they are stored, with when the export was made. Sessions oldest first, summaries by day.
 */
export function journalJsonExport({ from, to, sessions, summaries, now = Date.now() }) {
  const range = orderedRange(from, to);
  const ordered = [...(sessions ?? [])].sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));
  const days = [...(summaries ?? [])].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  return `${JSON.stringify(
    { exportedAt: new Date(now).toISOString(), from: range.from, to: range.to, sessions: ordered, summaries: days },
    null,
    2,
  )}\n`;
}
