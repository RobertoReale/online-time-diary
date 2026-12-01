// What the "Oggi" view shows (spec B5, row "Oggi"), computed from the day's summary and
// sessions. Pure: no chrome.*, indexedDB or document, so node --test can check it
// (PLAN.md section 1, "Pure logic is separate from chrome.*"); dashboard.js draws it.

import { DEFAULT_CATEGORY } from '../background/sessions.js';
import { videoWatch } from '../background/summary.js';
import { resolveCategoryColor } from './categories-model.js';

/** How many sites, videos and channels the lists of the view show. */
export const TOP_SHOWN = 10;

/**
 * The devices of a session, by its `device`, with the label every view shows. 'unknown' is
 * a session whose source cannot tell the device (a Takeout import, PLAN.md phase M9).
 */
export const DEVICE_LABELS = Object.freeze({ pc: 'PC', phone: 'Telefono', unknown: 'Sconosciuto' });

/** 'pc', 'phone' or 'unknown': the device of `session`, any other value counting as unknown. */
export function deviceOf(session) {
  return session?.device === 'pc' || session?.device === 'phone' ? session.device : 'unknown';
}

/** The label of `device` ('PC', 'Telefono', 'Sconosciuto'). */
export function deviceLabel(device) {
  return device === 'pc' || device === 'phone' ? DEVICE_LABELS[device] : DEVICE_LABELS.unknown;
}

const BACKGROUND_MODE = 'background_audio';

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** `HH:MM` of the instant `ms`, local time, 24-hour. */
export function formatClock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "0 min", "45 s", "12 min", "2 h 05 min": the readable length of `sec` seconds. */
export function formatDuration(sec) {
  const whole = Number.isFinite(sec) ? Math.round(sec) : 0;
  if (whole <= 0) return '0 min';
  if (whole < 60) return `${whole} s`;
  const minutes = Math.round(whole / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${pad2(minutes % 60)} min`;
}

/** Local midnight at the start of `day` (`YYYY-MM-DD`) and the next one, in ms. */
export function dayBounds(day) {
  const [y, m, d] = day.split('-').map(Number);
  return { start: new Date(y, m - 1, d).getTime(), end: new Date(y, m - 1, d + 1).getTime() };
}

/**
 * The sessions of `day` the summary counts (the same rule as computeDaySummary: the day
 * matches, start and end are numbers, the session is not empty), in time order.
 */
export function daySessions(day, sessions) {
  return (sessions ?? [])
    .filter((s) => s?.day === day && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start || a.end - b.end || (String(a.id) < String(b.id) ? -1 : 1));
}

/**
 * The seconds of a summary's `byDevice` as `{ pc, phone, unknown }`, every device other
 * than the PC and the phone counted as unknown.
 */
export function devicesSec(byDevice) {
  const result = { pc: 0, phone: 0, unknown: 0 };
  for (const [device, sec] of Object.entries(byDevice ?? {})) {
    if (Number.isFinite(sec)) result[device === 'pc' || device === 'phone' ? device : 'unknown'] += sec;
  }
  return result;
}

/** The label of the devices number: "PC / telefono", "/ sconosciuto" added when it has time. */
export function devicesStatLabel(unknownSec) {
  return unknownSec > 0 ? 'PC / telefono / sconosciuto' : 'PC / telefono';
}

/**
 * The four numbers at the top of the view, from the day's summary: total time, PC and
 * phone time (and the time of an unknown device, when there is any), minutes of YouTube
 * watched, number of videos. Each has its raw value and the text shown.
 */
export function todayStats(summary) {
  const totalSec = summary?.totalSec ?? 0;
  const { pc: pcSec, phone: phoneSec, unknown: unknownSec } = devicesSec(summary?.byDevice);
  const youtubeMinutes = Math.round((summary?.youtube?.watchedSec ?? 0) / 60);
  const videos = summary?.youtube?.videos ?? 0;
  const texts = [formatDuration(pcSec), formatDuration(phoneSec)];
  if (unknownSec > 0) texts.push(formatDuration(unknownSec));
  return {
    total: { sec: totalSec, text: formatDuration(totalSec) },
    devices: {
      pcSec,
      phoneSec,
      unknownSec,
      pcText: formatDuration(pcSec),
      phoneText: formatDuration(phoneSec),
      unknownText: formatDuration(unknownSec),
      label: devicesStatLabel(unknownSec),
      text: texts.join(' / '),
    },
    youtube: { minutes: youtubeMinutes, text: `${youtubeMinutes} min` },
    videos: { count: videos, text: String(videos) },
  };
}

function sessionLabel(s) {
  const what = s.title || s.domain || 'senza titolo';
  const parts = [`${formatClock(s.start)}–${formatClock(s.end)}`, what, s.category || DEFAULT_CATEGORY];
  if (s.mode === BACKGROUND_MODE) parts.push('in sottofondo');
  if (s.estimated === true) parts.push('stimata');
  return parts.join(' · ');
}

/**
 * The lanes of the timeline of `day`: 'pc' and 'phone' always, 'unknown' ("Sconosciuto")
 * only when the day has a session of an unknown device (PLAN.md task M9.4).
 */
export function timelineLanes(day, sessions) {
  const lanes = ['pc', 'phone'];
  if (daySessions(day, sessions).some((s) => deviceOf(s) === 'unknown')) lanes.push('unknown');
  return lanes;
}

/**
 * The blocks of the 24-hour timeline: one per session of `day`, on the lane of its device
 * ('pc', 'phone' or 'unknown', see deviceOf), placed as a percentage of the day and
 * coloured by category. A video in the background is flagged, so it can be drawn apart
 * from the page in front that it overlaps (PLAN.md invariant 11); so is an estimated
 * session, drawn hatched (spec B3b).
 */
export function timelineBlocks(day, sessions, colorMap) {
  const bounds = dayBounds(day);
  const length = bounds.end - bounds.start;
  return daySessions(day, sessions)
    .map((s) => {
      const from = Math.max(s.start, bounds.start);
      const to = Math.min(s.end, bounds.end);
      const category = s.category || DEFAULT_CATEGORY;
      return {
        id: s.id,
        lane: deviceOf(s),
        leftPct: ((from - bounds.start) / length) * 100,
        widthPct: (Math.max(0, to - from) / length) * 100,
        category,
        color: resolveCategoryColor(category, colorMap),
        background: s.mode === BACKGROUND_MODE,
        estimated: s.estimated === true,
        label: sessionLabel(s),
      };
    });
}

/** Hour marks for the timeline's axis, every `step` hours from 00 to 24, in local time. */
export function hourTicks(day, step = 3) {
  const bounds = dayBounds(day);
  const [y, m, d] = day.split('-').map(Number);
  const ticks = [];
  for (let hour = 0; hour <= 24; hour += step) {
    const at = new Date(y, m - 1, d, hour).getTime();
    ticks.push({ label: pad2(hour), leftPct: ((at - bounds.start) / (bounds.end - bounds.start)) * 100 });
  }
  return ticks;
}

/** The bars by category: `[{ category, sec, color }]`, longest first, empty ones left out. */
export function categoryBars(summary, colorMap) {
  return Object.entries(summary?.byCategory ?? {})
    .filter(([, sec]) => sec > 0)
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .map(([category, sec]) => ({ category, sec, color: resolveCategoryColor(category, colorMap) }));
}

/**
 * The videos of `day` by time watched (videoWatch: measured, or the estimate's own time):
 * `[{ videoId, title, channel, isShort, watchedSec }]`,
 * at most `limit`. A video watched in several sessions is one entry; its title and
 * channel are the latest known.
 */
export function topVideos(day, sessions, limit = TOP_SHOWN) {
  const byVideo = new Map();
  const own = daySessions(day, sessions);
  const watch = videoWatch(own);
  for (const s of own) {
    const yt = s.yt;
    if (!yt?.videoId) continue;
    const entry = byVideo.get(yt.videoId) ?? {
      videoId: yt.videoId,
      title: '',
      channel: null,
      isShort: Boolean(yt.isShort),
      watchedSec: 0,
    };
    entry.watchedSec += watch.get(s)?.sec ?? 0;
    if (s.title) entry.title = s.title;
    if (yt.channel) entry.channel = yt.channel;
    byVideo.set(yt.videoId, entry);
  }
  return [...byVideo.values()]
    .map((entry) => ({ ...entry, watchedSec: Math.round(entry.watchedSec) }))
    .sort((a, b) => b.watchedSec - a.watchedSec || (a.videoId < b.videoId ? -1 : 1))
    .slice(0, limit);
}

/** The chronological list of the day's sessions, as the rows of the view's table. */
export function sessionRows(day, sessions, colorMap) {
  return daySessions(day, sessions).map((s) => {
    const category = s.category || DEFAULT_CATEGORY;
    return {
      id: s.id,
      time: `${formatClock(s.start)}–${formatClock(s.end)}`,
      durationSec: Math.round((s.end - s.start) / 1000),
      device: deviceLabel(deviceOf(s)),
      category,
      color: resolveCategoryColor(category, colorMap),
      title: s.title || s.domain || '',
      domain: s.domain || '',
      background: s.mode === BACKGROUND_MODE,
      estimated: s.estimated === true,
    };
  });
}
