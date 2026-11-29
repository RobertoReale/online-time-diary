// Pure logic of the extension popup (spec B5, "Popup"): today's three summary values
// and the pause state and targets. No chrome.*, indexedDB or document, so node --test
// can check it (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { categoryBars, formatClock, todayStats } from '../dashboard/today-model.js';
import { localDay, nextLocalMidnight } from '../shared/utils.js';

export const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * The three numbers shown by the popup for today's summary: total time, top category
 * (with its fixed colour, or null when nothing was recorded today), and YouTube minutes
 * watched.
 */
export function popupSummary(summary) {
  const stats = todayStats(summary);
  const top = categoryBars(summary)[0] ?? null;
  return {
    total: stats.total,
    topCategory: top ? { name: top.category, sec: top.sec, color: top.color } : null,
    youtube: stats.youtube,
  };
}

/** Target timestamp (`meta.paused.until`) for a pause button ('hour' or 'tomorrow'). */
export function pauseUntilFor(kind, now = Date.now()) {
  if (kind === 'hour') return now + ONE_HOUR_MS;
  if (kind === 'tomorrow') return nextLocalMidnight(now);
  throw new TypeError(`unknown pause kind: ${kind}`);
}

/** The active `{ until }` pause at `now`, or null when not paused or already expired. */
export function activePause(paused, now = Date.now()) {
  if (!paused || typeof paused !== 'object') return null;
  if (paused.until != null && paused.until <= now) return null;
  return { until: paused.until ?? null };
}

/** Short Italian status text for the current pause state, with 24-hour times. */
export function pauseStatusText(paused, now = Date.now()) {
  const current = activePause(paused, now);
  if (!current) return 'Tracciamento attivo';
  if (current.until == null) return 'Tracciamento in pausa';
  const until = current.until;
  const untilDay = localDay(until);
  if (untilDay === localDay(now)) return `In pausa fino alle ${formatClock(until)}`;
  const tomorrow = localDay(nextLocalMidnight(now));
  if (untilDay === tomorrow) return `In pausa fino a domani alle ${formatClock(until)}`;
  return `In pausa fino al ${untilDay} ${formatClock(until)}`;
}
