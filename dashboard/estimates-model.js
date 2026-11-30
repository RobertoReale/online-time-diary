// Estimated sessions in the dashboard (spec B3b: "La dashboard mostra le stime separate
// (barre tratteggiate) e ha un interruttore 'includi stime'"). A session is estimated when
// its time was guessed rather than measured: the phone's synced visits (B3a) and videos
// (B3b). The views draw them hatched and, with "includi stime" off, leave them out of every
// number. Pure: no chrome.*, indexedDB or document, so node --test can check it (PLAN.md
// section 1, "Pure logic is separate from chrome.*"); dashboard.js reads the data and draws it.

import { computeDaySummary } from '../background/summary.js';
import { categoryStack } from './period-model.js';
import { categoryBars } from './today-model.js';

/** True when the session's time is an estimate (`estimated: true`); anything else is measured. */
export function isEstimated(session) {
  return session?.estimated === true;
}

/** The sessions whose time was measured: what the views count with "includi stime" off. */
export function withoutEstimates(sessions) {
  return (sessions ?? []).filter((s) => !isEstimated(s));
}

/**
 * The summary of `day` counting only measured sessions. `stored` (the day's summary,
 * estimates included) is returned as it is when the day has no estimated session, so a
 * day without estimates costs nothing and reads exactly as stored.
 */
export function exactDaySummary(day, sessions, stored) {
  const own = (sessions ?? []).filter((s) => s?.day === day);
  if (stored && !own.some(isEstimated)) return stored;
  return computeDaySummary(day, withoutEstimates(own));
}

/**
 * The summaries of `days` with and without estimates: `{ full, exact }`, two Maps from a
 * day to its summary. `stored` maps a day to its stored summary (estimates included);
 * `sessions` holds the sessions of those days. A day missing from `stored` is computed
 * from its sessions.
 */
export function daySummaries(days, stored, sessions) {
  const byDay = new Map(days.map((day) => [day, []]));
  for (const s of sessions ?? []) byDay.get(s?.day)?.push(s);
  const full = new Map();
  const exact = new Map();
  for (const day of days) {
    const own = byDay.get(day);
    const summary = stored.get(day) ?? computeDaySummary(day, own);
    full.set(day, summary);
    exact.set(day, exactDaySummary(day, own, summary));
  }
  return { full, exact };
}

/**
 * The time the estimates add to a category: its time with estimates (`fullSec`) minus its
 * time without (`exactSec`), never below 0. Sessions of one device that overlap count once
 * (computeDaySummary), so this is exactly how much the bar shrinks when estimates are off.
 */
export function estimatedPart(fullSec, exactSec) {
  return Math.max(0, (fullSec ?? 0) - (exactSec ?? 0));
}

/**
 * The bars by category of "Oggi" split into measured and estimated time: `[{ category,
 * sec, exactSec, estimatedSec, color }]`, longest first (by `sec`, the whole bar), empty
 * ones left out. `full` is the day's summary with estimates, `exact` without.
 */
export function splitCategoryBars(full, exact, colorMap) {
  return categoryBars(full, colorMap).map((bar) => {
    const estimatedSec = Math.min(bar.sec, estimatedPart(bar.sec, exact?.byCategory?.[bar.category]));
    return { ...bar, exactSec: bar.sec - estimatedSec, estimatedSec };
  });
}

/**
 * The stacked daily bars of "Settimana / Mese" split into measured and estimated time:
 * categoryStack of the `full` summaries, each dataset with `exactSec` and `estimatedSec`
 * next to `sec` (one value per day; `exactSec + estimatedSec === sec`). `exact` maps a day
 * to its summary without estimates.
 */
export function splitCategoryStack(days, full, exact, colorMap) {
  const stack = categoryStack(days, full, colorMap);
  return {
    labels: stack.labels,
    datasets: stack.datasets.map((ds) => {
      const estimatedSec = ds.sec.map((sec, i) =>
        Math.min(sec, estimatedPart(sec, exact.get(days[i])?.byCategory?.[ds.category])),
      );
      return { ...ds, exactSec: ds.sec.map((sec, i) => sec - estimatedSec[i]), estimatedSec };
    }),
  };
}

/** The seconds the estimates add to the day's total time: `full.totalSec - exact.totalSec`, at least 0. */
export function estimatedTotal(full, exact) {
  return estimatedPart(full?.totalSec, exact?.totalSec);
}
