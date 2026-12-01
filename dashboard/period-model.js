// What the "Settimana / Mese" view shows (spec B5, row "Settimana / Mese", and the YouTube
// view "come vista a sé per settimana e mese"), computed from the daily summaries of the
// period and, for the YouTube hours, from its video sessions. Pure: no chrome.*,
// indexedDB or document, so node --test can check it (PLAN.md section 1, "Pure logic is
// separate from chrome.*"); dashboard.js reads the data and draws it.

import { resolveCategoryColor } from './categories-model.js';
import { TOP_SHOWN } from './today-model.js';
import { watchedByHour } from './youtube-model.js';

const MONTHS = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
];

/** The weekdays from Monday, the first day of the Italian week: short and full names. */
export const WEEKDAYS = Object.freeze([
  { short: 'lun', name: 'lunedì' },
  { short: 'mar', name: 'martedì' },
  { short: 'mer', name: 'mercoledì' },
  { short: 'gio', name: 'giovedì' },
  { short: 'ven', name: 'venerdì' },
  { short: 'sab', name: 'sabato' },
  { short: 'dom', name: 'domenica' },
]);

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** `YYYY-MM-DD` of a local Date. */
function dayOf(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** The local Date at midnight of `day` (`YYYY-MM-DD`), or null when it is not a real date. */
function dateOf(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? '');
  if (!match) return null;
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? date : null;
}

/** The days from `first` to `last` included, built with local Date constructors. */
function daysBetween(first, last) {
  const start = dateOf(first);
  const days = [];
  for (let i = 0; ; i++) {
    const day = dayOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    if (day > last) return days;
    days.push(day);
  }
}

/** 0 for Monday ... 6 for Sunday. */
function weekdayIndex(day) {
  return (dateOf(day).getDay() + 6) % 7;
}

function weekPeriod(day) {
  const date = dateOf(day);
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - weekdayIndex(day));
  const first = dayOf(monday);
  const last = dayOf(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6));
  return { kind: 'week', first, last, days: daysBetween(first, last) };
}

function monthPeriod(year, monthIndex) {
  const first = dayOf(new Date(year, monthIndex, 1));
  const last = dayOf(new Date(year, monthIndex + 1, 0));
  return { kind: 'month', first, last, days: daysBetween(first, last) };
}

/**
 * The period of the view: `{ kind: 'week' | 'month', first, last, days }`, `days` being
 * every `YYYY-MM-DD` from `first` to `last`. A week runs from Monday to Sunday. `query` is
 * the part of the address after `#settimana?`: `settimana=<a day of the week>` or
 * `mese=YYYY-MM`; without either (or with a value that is not a date) it is the week of
 * `today`.
 */
export function parsePeriod(query, today) {
  const params = new URLSearchParams(query ?? '');
  const month = /^(\d{4})-(\d{2})$/.exec(params.get('mese') ?? '');
  if (month && Number(month[2]) >= 1 && Number(month[2]) <= 12) return monthPeriod(Number(month[1]), Number(month[2]) - 1);
  const day = params.get('settimana');
  if (dateOf(day)) return weekPeriod(day);
  return weekPeriod(today);
}

/** The address query that names `period` (the inverse of parsePeriod). */
export function periodQuery(period) {
  return period.kind === 'month' ? `mese=${period.first.slice(0, 7)}` : `settimana=${period.first}`;
}

/** The period of the same kind just before `period`. */
export function previousPeriod(period) {
  const first = dateOf(period.first);
  if (period.kind === 'month') return monthPeriod(first.getFullYear(), first.getMonth() - 1);
  return weekPeriod(dayOf(new Date(first.getFullYear(), first.getMonth(), first.getDate() - 7)));
}

/** The period of the same kind just after `period`. */
export function nextPeriod(period) {
  const first = dateOf(period.first);
  if (period.kind === 'month') return monthPeriod(first.getFullYear(), first.getMonth() + 1);
  return weekPeriod(dayOf(new Date(first.getFullYear(), first.getMonth(), first.getDate() + 7)));
}

/** The week or month of `today`, of the given kind. */
export function currentPeriod(kind, today) {
  if (kind === 'month') {
    const date = dateOf(today);
    return monthPeriod(date.getFullYear(), date.getMonth());
  }
  return weekPeriod(today);
}

/**
 * The months the period picker offers (PLAN.md task M9.4): every month of `dataDays` (the
 * days that have data, `YYYY-MM-DD`, in any order) up to the month of `today`, and the
 * month of `today` itself, newest first: `[{ value: 'YYYY-MM', label: 'novembre 2026' }]`.
 * Values that are not days, and days after `today`, are ignored.
 */
export function monthChoices(dataDays, today) {
  const current = today.slice(0, 7);
  const months = new Set([current]);
  for (const day of dataDays ?? []) {
    if (typeof day !== 'string' || !dateOf(day) || day > today) continue;
    months.add(day.slice(0, 7));
  }
  return [...months]
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map((value) => ({ value, label: periodLabel(monthPeriod(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1)) }));
}

/** "16–22 novembre 2026", "30 novembre – 6 dicembre 2026", "novembre 2026". */
export function periodLabel(period) {
  const first = dateOf(period.first);
  const last = dateOf(period.last);
  if (period.kind === 'month') return `${MONTHS[first.getMonth()]} ${first.getFullYear()}`;
  const end = `${last.getDate()} ${MONTHS[last.getMonth()]} ${last.getFullYear()}`;
  if (first.getFullYear() !== last.getFullYear()) {
    return `${first.getDate()} ${MONTHS[first.getMonth()]} ${first.getFullYear()} – ${end}`;
  }
  if (first.getMonth() !== last.getMonth()) return `${first.getDate()} ${MONTHS[first.getMonth()]} – ${end}`;
  return `${first.getDate()}–${end}`;
}

/** "la settimana precedente" or "il mese precedente". */
export function previousName(period) {
  return period.kind === 'month' ? 'il mese precedente' : 'la settimana precedente';
}

/** "lun 16": the short label of `day` on the axis of the bars. */
export function dayLabel(day) {
  return `${WEEKDAYS[weekdayIndex(day)].short} ${dateOf(day).getDate()}`;
}

/**
 * The days the comparison puts side by side: `{ current, previous, partial }`. A period
 * that is over is compared whole with the whole previous one. The period that holds
 * `today` has only its first days behind it, so those are compared with the same number
 * of first days of the previous period (`partial` true): otherwise every week would look
 * shorter than the last one until Sunday. A period after `today` has nothing to compare.
 */
export function comparedDays(period, previous, today) {
  if (today > period.last) return { current: period.days, previous: previous.days, partial: false };
  const elapsed = period.days.filter((day) => day <= today).length;
  return { current: period.days.slice(0, elapsed), previous: previous.days.slice(0, elapsed), partial: true };
}

/** The days of `days` that have begun by `today`. */
export function elapsedDays(days, today) {
  return days.filter((day) => day <= today);
}

function addTo(target, key, value) {
  if (!Number.isFinite(value) || value === 0) return;
  target[key] = (target[key] ?? 0) + value;
}

/**
 * The summaries of `days` (`summaries` maps a day to its summary; a day without one counts
 * as empty) added together: `{ totalSec, byDevice: { pc, phone, ... }, byCategory,
 * youtube: { watchedSec, backgroundSec } }`.
 */
export function periodTotals(days, summaries) {
  const totals = { totalSec: 0, byDevice: { pc: 0, phone: 0 }, byCategory: {}, youtube: { watchedSec: 0, backgroundSec: 0 } };
  for (const day of days) {
    const summary = summaries.get(day);
    if (!summary) continue;
    totals.totalSec += summary.totalSec ?? 0;
    for (const [device, sec] of Object.entries(summary.byDevice ?? {})) addTo(totals.byDevice, device, sec);
    for (const [category, sec] of Object.entries(summary.byCategory ?? {})) addTo(totals.byCategory, category, sec);
    totals.youtube.watchedSec += summary.youtube?.watchedSec ?? 0;
    totals.youtube.backgroundSec += summary.youtube?.backgroundSec ?? 0;
  }
  return totals;
}

/**
 * The channels of the period by playback time, `[{ channel, sec }]`, at most `limit`:
 * the days' `topChannels` added together. Each summary keeps its first 20 channels, so a
 * channel that never made a day's first 20 is missing from the period too.
 */
export function periodChannels(days, summaries, limit = TOP_SHOWN) {
  const byChannel = new Map();
  for (const day of days) {
    for (const { channel, sec } of summaries.get(day)?.youtube?.topChannels ?? []) {
      if (channel) byChannel.set(channel, (byChannel.get(channel) ?? 0) + (sec ?? 0));
    }
  }
  return [...byChannel]
    .map(([channel, sec]) => ({ channel, sec }))
    .sort((a, b) => b.sec - a.sec || (a.channel < b.channel ? -1 : a.channel > b.channel ? 1 : 0))
    .slice(0, limit);
}

/**
 * The stacked bars: one label per day and one dataset per category that has time in the
 * period, `{ labels, datasets: [{ category, color, sec: [one value per day] }] }`. The
 * categories go from the largest of the period to the smallest, so the largest sits at
 * the bottom of every bar.
 */
export function categoryStack(days, summaries, colorMap) {
  const totals = periodTotals(days, summaries).byCategory;
  const categories = Object.keys(totals)
    .filter((category) => totals[category] > 0)
    .sort((a, b) => totals[b] - totals[a] || (a < b ? -1 : 1));
  return {
    labels: days.map(dayLabel),
    datasets: categories.map((category) => ({
      category,
      color: resolveCategoryColor(category, colorMap),
      sec: days.map((day) => summaries.get(day)?.byCategory?.[category] ?? 0),
    })),
  };
}

/**
 * The map hour × weekday: seven rows from Monday, each `{ short, name, hours }` with the
 * 24 hours in seconds, the days of the period on that weekday added together (from the
 * summaries' `byHour`), and `maxSec`, the largest cell.
 */
export function weekdayHourMap(days, summaries) {
  const rows = WEEKDAYS.map(({ short, name }) => ({ short, name, hours: new Array(24).fill(0) }));
  for (const day of days) {
    const byHour = summaries.get(day)?.byHour;
    if (!Array.isArray(byHour)) continue;
    const row = rows[weekdayIndex(day)];
    for (let hour = 0; hour < 24; hour++) row.hours[hour] += Number.isFinite(byHour[hour]) ? byHour[hour] : 0;
  }
  const maxSec = Math.max(0, ...rows.flatMap((row) => row.hours));
  return { rows, maxSec };
}

/** The playback time of `days` by local hour of the day: 24 values in seconds. */
export function youtubeHours(days, sessions) {
  const byDay = new Map(days.map((day) => [day, []]));
  for (const s of sessions ?? []) byDay.get(s?.day)?.push(s);
  const seconds = new Array(24).fill(0);
  for (const [day, own] of byDay) {
    watchedByHour(day, own).forEach((sec, hour) => {
      seconds[hour] += sec;
    });
  }
  return seconds;
}

/**
 * A change in time with its sign, rounded to the minute: "+3 h", "−1 h 05 min",
 * "+45 min", "±0 min".
 */
export function formatChange(sec) {
  const minutes = Math.round(Math.abs(Number.isFinite(sec) ? sec : 0) / 60);
  if (minutes === 0) return '±0 min';
  const sign = sec > 0 ? '+' : '−';
  if (minutes < 60) return `${sign}${minutes} min`;
  const rest = minutes % 60;
  return `${sign}${Math.floor(minutes / 60)} h${rest ? ` ${pad2(rest)} min` : ''}`;
}

/**
 * The comparison with the previous period, as lines of text in the style of the spec
 * ("+3 h di YouTube"): `[{ key, diffSec, text }]`. The total and YouTube come first and
 * are always there; then each category whose time changed by at least a minute, the
 * largest change first.
 */
export function comparisonLines(current, previous) {
  const youtubeDiff = current.youtube.watchedSec - previous.youtube.watchedSec;
  const totalDiff = current.totalSec - previous.totalSec;
  const lines = [
    { key: 'total', diffSec: totalDiff, text: `${formatChange(totalDiff)} in totale` },
    { key: 'youtube', diffSec: youtubeDiff, text: `${formatChange(youtubeDiff)} di YouTube` },
  ];
  const categories = new Set([...Object.keys(current.byCategory), ...Object.keys(previous.byCategory)]);
  const changes = [...categories]
    .map((category) => ({ category, diffSec: (current.byCategory[category] ?? 0) - (previous.byCategory[category] ?? 0) }))
    .filter(({ diffSec }) => Math.round(Math.abs(diffSec) / 60) > 0)
    .sort((a, b) => Math.abs(b.diffSec) - Math.abs(a.diffSec) || (a.category < b.category ? -1 : 1));
  for (const { category, diffSec } of changes) {
    lines.push({ key: `category:${category}`, diffSec, text: `${formatChange(diffSec)} di ${category}` });
  }
  return lines;
}

/**
 * The days of `days` up to `today` that have no summary in `summaries`: the dashboard
 * computes them from their sessions. Days after `today` have nothing to compute.
 */
export function missingSummaryDays(days, summaries, today) {
  return days.filter((day) => day <= today && !summaries.has(day));
}
