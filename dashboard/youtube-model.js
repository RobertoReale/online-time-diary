// What the YouTube section of "Oggi" shows (spec B5, "Vista YouTube"), computed from the
// day's sessions. Pure: no chrome.*, indexedDB or document, so node --test can check it
// (PLAN.md section 1, "Pure logic is separate from chrome.*"); dashboard.js draws it.

import { videoWatch } from '../background/summary.js';
import { TOP_SHOWN, daySessions, dayBounds, formatClock, deviceOf, deviceLabel } from './today-model.js';

const BACKGROUND_MODE = 'background_audio';

/**
 * The columns of the per-device numbers: the devices, then the whole day. The column of an
 * unknown device (`optional`) is shown only on a day that has a video of one.
 */
export const YOUTUBE_COLUMNS = Object.freeze([
  { key: 'pc', label: 'PC' },
  { key: 'phone', label: 'Telefono' },
  { key: 'unknown', label: 'Sconosciuto', optional: true },
  { key: 'total', label: 'Totale' },
]);

/**
 * The watched time of the video sessions of `day` (videoWatch over all the day's sessions,
 * so an estimate counts only the moments no other session of its device holds).
 */
function watchOf(day, sessions) {
  const watch = videoWatch(daySessions(day, sessions));
  return (session) => watch.get(session) ?? { sec: 0, pieces: null };
}

/** The video sessions of `day` (those with a `yt.videoId`), in time order. */
function videoSessions(day, sessions) {
  return daySessions(day, sessions).filter((s) => s.yt?.videoId);
}

function emptyCounts() {
  return { watchedSec: 0, backgroundSec: 0, videos: new Set(), shorts: new Set() };
}

function finishCounts(counts) {
  return {
    watchedSec: Math.round(counts.watchedSec),
    watchedMinutes: Math.round(counts.watchedSec / 60),
    videos: counts.videos.size,
    shorts: counts.shorts.size,
    backgroundSec: Math.round(counts.backgroundSec),
    backgroundMinutes: Math.round(counts.backgroundSec / 60),
  };
}

/**
 * Minutes watched, number of videos and of Shorts, and minutes in the background of `day`,
 * for the PC, for the phone, for an unknown device (any other `device`, see deviceOf) and
 * for the whole day: `{ pc, phone, unknown, total }`, each
 * `{ watchedSec, watchedMinutes, videos, shorts, backgroundSec, backgroundMinutes }`.
 * They are measured like the daily summary's `youtube` block (computeDaySummary): watched
 * time is the playback time of each video session, background time the full length of the
 * background ones, videos and Shorts are distinct ids. So `total` matches the summary, and
 * a video seen on both devices counts once in `total` and once on each device.
 */
export function youtubeByDevice(day, sessions) {
  const counts = { pc: emptyCounts(), phone: emptyCounts(), unknown: emptyCounts(), total: emptyCounts() };
  const watch = watchOf(day, sessions);
  for (const s of videoSessions(day, sessions)) {
    const targets = [counts.total, counts[deviceOf(s)]];
    for (const target of targets) {
      target.watchedSec += watch(s).sec;
      if (s.mode === BACKGROUND_MODE) target.backgroundSec += (s.end - s.start) / 1000;
      (s.yt.isShort ? target.shorts : target.videos).add(s.yt.videoId);
    }
  }
  return {
    pc: finishCounts(counts.pc),
    phone: finishCounts(counts.phone),
    unknown: finishCounts(counts.unknown),
    total: finishCounts(counts.total),
  };
}

/**
 * The channels of `day` by playback time: `[{ channel, watchedSec, videos }]`, where
 * `videos` counts the distinct videos and Shorts of that channel. At most `limit`.
 */
export function youtubeChannels(day, sessions, limit = TOP_SHOWN) {
  const byChannel = new Map();
  const watch = watchOf(day, sessions);
  for (const s of videoSessions(day, sessions)) {
    if (!s.yt.channel) continue;
    const entry = byChannel.get(s.yt.channel) ?? { channel: s.yt.channel, watchedSec: 0, ids: new Set() };
    entry.watchedSec += watch(s).sec;
    entry.ids.add(s.yt.videoId);
    byChannel.set(s.yt.channel, entry);
  }
  return [...byChannel.values()]
    .map(({ channel, watchedSec, ids }) => ({ channel, watchedSec: Math.round(watchedSec), videos: ids.size }))
    .sort((a, b) => b.watchedSec - a.watchedSec || (a.channel < b.channel ? -1 : a.channel > b.channel ? 1 : 0))
    .slice(0, limit);
}

/**
 * The longest videos of `day`, by their own length (`yt.videoDurationSec`):
 * `[{ videoId, title, channel, isShort, videoDurationSec, watchedSec }]`, at most `limit`.
 * A video whose length is not known has no place in it. A video watched in several
 * sessions is one entry, with the playback time of all of them; its title, channel and
 * length are the latest known.
 */
export function longestVideos(day, sessions, limit = TOP_SHOWN) {
  const byVideo = new Map();
  const watch = watchOf(day, sessions);
  for (const s of videoSessions(day, sessions)) {
    const yt = s.yt;
    const entry = byVideo.get(yt.videoId) ?? {
      videoId: yt.videoId,
      title: '',
      channel: null,
      isShort: Boolean(yt.isShort),
      videoDurationSec: null,
      watchedSec: 0,
    };
    entry.watchedSec += watch(s).sec;
    if (s.title) entry.title = s.title;
    if (yt.channel) entry.channel = yt.channel;
    if (Number.isFinite(yt.videoDurationSec) && yt.videoDurationSec > 0) entry.videoDurationSec = yt.videoDurationSec;
    byVideo.set(yt.videoId, entry);
  }
  return [...byVideo.values()]
    .filter((entry) => entry.videoDurationSec !== null)
    .map((entry) => ({ ...entry, videoDurationSec: Math.round(entry.videoDurationSec), watchedSec: Math.round(entry.watchedSec) }))
    .sort((a, b) => b.videoDurationSec - a.videoDurationSec || b.watchedSec - a.watchedSec || (a.videoId < b.videoId ? -1 : 1))
    .slice(0, limit);
}

/**
 * Playback time of `day` by local hour: 24 values in seconds. A measured session's playback
 * time is spread over the hours its span covers, in proportion to the part of the span in
 * each hour (the session records how much was played, not when); an estimated one counts
 * the moments that are its own (videoWatch `pieces`) in the hours they fall in, so an hour
 * never holds more estimated time than it lasts. A part outside the day is left out. Hours
 * come from local Date constructors, so a day with a clock change still has its hours in
 * the right place.
 */
export function watchedByHour(day, sessions) {
  const { start: dayStart, end: dayEnd } = dayBounds(day);
  const [y, m, d] = day.split('-').map(Number);
  const hourStart = (hour) => new Date(y, m - 1, d, hour).getTime();
  const seconds = new Array(24).fill(0);
  const addSpan = (from, to, sec) => {
    for (let hour = 0; hour < 24; hour++) {
      const overlap = Math.min(to, hourStart(hour + 1)) - Math.max(from, hourStart(hour));
      if (overlap > 0) seconds[hour] += (sec * overlap) / (to - from);
    }
  };
  const watch = watchOf(day, sessions);
  for (const s of videoSessions(day, sessions)) {
    const { sec, pieces } = watch(s);
    if (sec === 0) continue;
    if (pieces) {
      for (const piece of pieces) {
        const from = Math.max(piece.start, dayStart);
        const to = Math.min(piece.end, dayEnd);
        if (to > from) addSpan(from, to, (to - from) / 1000);
      }
      continue;
    }
    const from = Math.max(s.start, dayStart);
    const to = Math.min(s.end, dayEnd);
    if (to <= from) continue;
    addSpan(s.start, s.end, sec);
  }
  return seconds.map((sec) => Math.round(sec));
}

/**
 * The YouTube searches of `day` in time order: `[{ id, time, query, device }]`, `time`
 * being the local `HH:MM` the results page was opened. Coming back to the same results
 * page (another session with the same query, no other YouTube search in between) is not
 * a new search, so it is listed once.
 */
export function youtubeSearches(day, sessions) {
  const searches = [];
  for (const s of daySessions(day, sessions)) {
    if (s.search?.engine !== 'youtube' || !s.search.query) continue;
    if (searches.at(-1)?.query === s.search.query) continue;
    searches.push({
      id: s.id,
      time: formatClock(s.start),
      query: s.search.query,
      device: deviceLabel(deviceOf(s)),
    });
  }
  return searches;
}
