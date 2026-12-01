// Videos watched with the YouTube account on any device, read from the page
// https://www.youtube.com/feed/history (spec B3b, "Lettura della pagina").
//
// The pure part turns the page's HTML into a list of videos, each with the day of the
// section it sits in (collectVideos), and decides which of them become new phone sessions
// (decideNewSessions, spec B3b "Deduplica e salvataggio"). It never touches chrome.* or the
// network: the caller passes the HTML, the stored keys and the clock, so node --test drives
// it with a hand-built page (tests/fixtures/feed-history-synthetic.html,
// tests/yt-history-parser.test.js, tests/yt-history-sync.test.js).
//
// Only the adapter, createYtHistorySync, requests the page and calls chrome.tabs and
// chrome.alarms (PLAN.md section 1). Its request for /feed/history and the content
// script's are the only ones the extension makes for B3b (PLAN.md invariant 1).
//
// YouTube changes the structure of this page often (videoRenderer, lockupViewModel,
// reelItemRenderer, shortsLockupViewModel, ...), so the walk looks for what a video is
// made of, an id next to a title, and not for the names of the objects that hold it.

import { domainOf, localDay, nextLocalMidnight } from '../shared/utils.js';
import { DEFAULT_CATEGORY } from './sessions.js';

/** Where the page assigns its data: `var ytInitialData = {...};` (or `window["ytInitialData"] = {...};`). */
const INITIAL_DATA_ASSIGNMENT = /(?:\bvar\s+ytInitialData|\bwindow\s*\[\s*["']ytInitialData["']\s*\])\s*=\s*/g;

/** A YouTube video id: exactly 11 letters, digits, "-" or "_". */
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** The keys that carry a video id: `videoId` in renderers and endpoints, `contentId` in lockups. */
const ID_KEYS = new Set(['videoId', 'contentId']);

/** The keys that carry a video's title: `title`, `headline` (reelItemRenderer), `primaryText` (shortsLockupViewModel). */
const TITLE_KEYS = new Set(['title', 'headline', 'primaryText']);

/** The keys that carry a channel name in renderers (lockups put it in their first metadata row). */
const CHANNEL_KEYS = new Set(['ownerText', 'longBylineText', 'shortBylineText']);

/** A video length as the page writes it: "8:05", "12:34", "1:02:03". */
const DURATION = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/;

/** A key whose value is a header (`header`, `itemSectionHeaderRenderer`, ...). */
const HEADER_KEY = /header/i;

/** A key that only Shorts have (`reelItemRenderer`, `reelWatchEndpoint`, `shortsLockupViewModel`). */
const SHORTS_KEY = /^(?:reel|shorts)/i;

/** Weekday names, without accents, to `Date.getDay()` numbers. */
const WEEKDAYS = new Map([
  ['domenica', 0], ['lunedi', 1], ['martedi', 2], ['mercoledi', 3], ['giovedi', 4], ['venerdi', 5], ['sabato', 6],
  ['sunday', 0], ['monday', 1], ['tuesday', 2], ['wednesday', 3], ['thursday', 4], ['friday', 5], ['saturday', 6],
]);

/** Month names and abbreviations, Italian and English, to `Date.getMonth()` numbers. */
const MONTHS = new Map([
  ['gen', 0], ['gennaio', 0], ['feb', 1], ['febbraio', 1], ['mar', 2], ['marzo', 2], ['apr', 3], ['aprile', 3],
  ['mag', 4], ['maggio', 4], ['giu', 5], ['giugno', 5], ['lug', 6], ['luglio', 6], ['ago', 7], ['agosto', 7],
  ['set', 8], ['settembre', 8], ['ott', 9], ['ottobre', 9], ['nov', 10], ['novembre', 10], ['dic', 11], ['dicembre', 11],
  ['jan', 0], ['january', 0], ['february', 1], ['march', 2], ['april', 3], ['may', 4], ['jun', 5], ['june', 5],
  ['jul', 6], ['july', 6], ['aug', 7], ['august', 7], ['sep', 8], ['sept', 8], ['september', 8],
  ['oct', 9], ['october', 9], ['november', 10], ['dec', 11], ['december', 11],
]);

/** Days back from today for the relative headers. */
const RELATIVE_DAYS = new Map([['oggi', 0], ['today', 0], ['ieri', 1], ['yesterday', 1]]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Index just after the JSON object or array that starts at `start`, or -1 when it never
 * closes. Brackets inside strings do not count, so a title like "a};b" is no end.
 */
function endOfJson(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * The object the page assigns to `ytInitialData` (`var ytInitialData = {...};`), parsed,
 * or null when the HTML has no such assignment or its value is not a JSON object.
 */
export function extractInitialData(html) {
  if (typeof html !== 'string') return null;
  for (const match of html.matchAll(INITIAL_DATA_ASSIGNMENT)) {
    const start = match.index + match[0].length;
    if (html[start] !== '{') continue;
    const end = endOfJson(html, start);
    if (end === -1) continue;
    try {
      const data = JSON.parse(html.slice(start, end));
      if (isObject(data)) return data;
    } catch {
      // Not JSON after all: try the next assignment, if there is one.
    }
  }
  return null;
}

/** `YYYY-MM-DD` of the local date `year`-`month`-`day`, or null when that date does not exist. */
function dayOf(year, month, day) {
  const date = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return localDay(date.getTime());
}

/**
 * The day (`YYYY-MM-DD`, local time) a section header of the history page stands for, seen
 * at `now`, or null when the text is not a day. Italian and English, any case, accents
 * optional: "Oggi"/"Today", "Ieri"/"Yesterday", a weekday name ("venerdì", "Friday": the
 * last such day before today, 1 to 7 days back), a date "27 nov" / "Nov 27" (month
 * abbreviated or in full, optional year: "27 nov 2025", "Nov 27, 2025"). A date without a
 * year is never after today: "27 dic" seen in January is December of the year before.
 */
export function headerToDay(text, now) {
  if (typeof text !== 'string') return null;
  const words = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .trim()
    .split(/\s+/);
  const today = new Date(now);
  const [year, month, date] = [today.getFullYear(), today.getMonth(), today.getDate()];

  if (words.length === 1) {
    const [word] = words;
    if (RELATIVE_DAYS.has(word)) return localDay(new Date(year, month, date - RELATIVE_DAYS.get(word)).getTime());
    if (WEEKDAYS.has(word)) {
      const back = (today.getDay() - WEEKDAYS.get(word) + 7) % 7 || 7;
      return localDay(new Date(year, month, date - back).getTime());
    }
    return null;
  }

  if (words.length !== 2 && words.length !== 3) return null;
  const [first, second, third] = words;
  let dayText;
  let monthName;
  if (/^\d{1,2}$/.test(first) && MONTHS.has(second)) [dayText, monthName] = [first, second];
  else if (MONTHS.has(first) && /^\d{1,2}$/.test(second)) [dayText, monthName] = [second, first];
  else return null;
  const monthIndex = MONTHS.get(monthName);
  const dayNumber = Number(dayText);

  if (third !== undefined) {
    if (!/^\d{4}$/.test(third)) return null;
    return dayOf(Number(third), monthIndex, dayNumber);
  }
  const thisYear = new Date(year, monthIndex, dayNumber);
  const startOfToday = new Date(year, month, date);
  return dayOf(thisYear > startOfToday ? year - 1 : year, monthIndex, dayNumber);
}

/**
 * The text of a YouTube text value: a plain string, `{ simpleText }`, `{ runs: [{ text }] }`
 * (joined), `{ content }` (view models) or `{ text: ... }`; trimmed, or null when empty.
 */
function textOf(value) {
  if (typeof value === 'string') return value.trim() || null;
  if (!isObject(value)) return null;
  if (typeof value.simpleText === 'string') return textOf(value.simpleText);
  if (Array.isArray(value.runs)) return textOf(value.runs.map((run) => (typeof run?.text === 'string' ? run.text : '')).join(''));
  if (typeof value.content === 'string') return textOf(value.content);
  if ('text' in value) return textOf(value.text);
  return null;
}

/** Every value under `node`, depth first in document order, with the key it sits under. */
function* entriesDeep(node, key) {
  yield [key, node];
  if (Array.isArray(node)) {
    for (const item of node) yield* entriesDeep(item, key);
  } else if (isObject(node)) {
    for (const [k, v] of Object.entries(node)) yield* entriesDeep(v, k);
  }
}

/**
 * The texts shown by a header: every text value in it, in document order (tracking
 * strings and other bare strings are not texts, except under a title key).
 */
function headerTexts(node) {
  const texts = [];
  const visit = (value, key) => {
    const text = isObject(value) || TITLE_KEYS.has(key) ? textOf(value) : null;
    if (text !== null) {
      texts.push(text);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
    } else if (isObject(value)) {
      for (const [k, v] of Object.entries(value)) visit(v, k);
    }
  };
  visit(node, undefined);
  return texts;
}

/**
 * The video ids and the title an object holds in its own fields or in objects nested in it
 * without passing through a list (a list means the object holds several items, as a
 * section or a shelf does). The title is the shallowest one met.
 */
function idsAndTitle(node) {
  const ids = new Set();
  let title = null;
  let level = [node];
  while (level.length > 0) {
    const next = [];
    for (const object of level) {
      for (const [key, value] of Object.entries(object)) {
        if (ID_KEYS.has(key) && typeof value === 'string' && VIDEO_ID.test(value)) ids.add(value);
        if (title === null && TITLE_KEYS.has(key)) title = textOf(value);
        if (isObject(value)) next.push(value);
      }
    }
    level = next;
  }
  return { ids, title };
}

/** The channel of a video object: a byline of a renderer, or the first part of a lockup's first metadata row. */
function channelOf(node) {
  for (const [key, value] of entriesDeep(node)) {
    if (CHANNEL_KEYS.has(key)) {
      const text = textOf(value);
      if (text !== null) return text;
    }
  }
  for (const [key, value] of entriesDeep(node)) {
    if (key === 'metadataRows' && Array.isArray(value)) {
      const text = textOf(value[0]?.metadataParts?.[0]?.text);
      if (text !== null) return text;
    }
  }
  return null;
}

/** The length in seconds of a video object: the first "M:SS" or "H:MM:SS" text outside its title, or null. */
function durationOf(node) {
  const search = (value) => {
    if (typeof value === 'string') {
      const match = DURATION.exec(value.trim());
      return match ? Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
    }
    const children = Array.isArray(value) ? value.map((item) => [null, item]) : isObject(value) ? Object.entries(value) : [];
    for (const [key, child] of children) {
      if (TITLE_KEYS.has(key)) continue;
      const found = search(child);
      if (found !== null) return found;
    }
    return null;
  };
  return search(node);
}

/** True when a video object, or the key it sits under, is a Short's. */
function isShortsItem(node, key) {
  for (const [k, value] of entriesDeep(node, key)) {
    if (typeof k === 'string' && SHORTS_KEY.test(k)) return true;
    if (typeof value === 'string' && (value.startsWith('/shorts/') || value === 'WEB_PAGE_TYPE_SHORTS')) return true;
  }
  return false;
}

/**
 * The videos of the history page's data (`extractInitialData`), in document order: every
 * object holding one video id (`videoId` or `contentId`) together with a title, in its own
 * fields or in objects nested in it without a list in between. Each is
 * `{ videoId, title, channel, durationSec, isShort, day }`: `channel` and `durationSec`
 * are null when the page does not show them, and `day` is the day of the last section
 * header met (`headerToDay` at `now`). A section's header counts before its videos
 * wherever its key sits in the JSON (the page puts it after them). A header whose text is
 * not a day gives its videos a null day, and so do videos before any header: a day is never
 * guessed. A video object is not searched for more videos.
 */
export function collectVideos(data, now) {
  const videos = [];
  let day = null;

  const walk = (node, key) => {
    if (typeof key === 'string' && HEADER_KEY.test(key)) {
      const texts = headerTexts(node);
      if (texts.length > 0) {
        day = texts.map((text) => headerToDay(text, now)).find((found) => found !== null) ?? null;
        return;
      }
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isObject(node)) return;

    const { ids, title } = idsAndTitle(node);
    if (ids.size === 1 && title !== null) {
      const [videoId] = ids;
      videos.push({ videoId, title, channel: channelOf(node), durationSec: durationOf(node), isShort: isShortsItem(node, key), day });
      return;
    }
    const keys = Object.keys(node);
    for (const k of [...keys.filter((k) => HEADER_KEY.test(k)), ...keys.filter((k) => !HEADER_KEY.test(k))]) walk(node[k], k);
  };

  walk(data);
  return videos;
}

// --- Deduplication and saving (spec B3b, "Deduplica e salvataggio") ---------------------

/** Name of the alarm that reads the history page (spec B3b: every 20 minutes). */
export const YT_HISTORY_SYNC_ALARM = 'yt-history-sync';

/** The alarm period, in minutes. */
export const YT_HISTORY_SYNC_PERIOD_MIN = 20;

/** The message that asks the content script of a YouTube tab to read the page (mode 2). */
export const YT_HISTORY_READ_MESSAGE = 'yt-history-read';

/** The tabs mode 2 may ask: the pages the content script runs on. */
export const YOUTUBE_TABS = 'https://www.youtube.com/*';

/** The longest estimated duration of a video seen on the phone. */
export const MAX_VIDEO_ESTIMATE_SEC = 20 * 60;

/** The estimated duration of a Short. */
export const SHORT_ESTIMATE_SEC = 30;

/** Reads that find no video for this long set the warning flag (spec, "Limiti noti e rischi"). */
export const NO_VIDEOS_WARNING_MS = 24 * 60 * 60 * 1000;

/** The `meta` key holding the time of the last read that found at least one video. */
export const LAST_YT_HISTORY_VIDEO_KEY = 'lastYtHistoryVideoAt';

/** The `meta` key holding the outcome of the last read (see createYtHistorySync's run). */
export const YT_HISTORY_LAST_READ_KEY = 'ytHistoryLastRead';

/** The `meta` key holding the time of the first read of the current run of reads with no video. */
export const YT_HISTORY_NO_VIDEOS_SINCE_KEY = 'ytHistoryNoVideosSince';

/** The `meta` key set to true while reads have found no video for NO_VIDEOS_WARNING_MS. */
export const YT_HISTORY_WARNING_KEY = 'ytHistoryNoVideosWarning';

/** The `videoId|day` key of a video on a day, as in the ytSeen table. */
export function videoDayKey(videoId, day) {
  return `${videoId}|${day}`;
}

/** The `videoId|day` keys of the PC's sessions of a YouTube video among `sessions`. */
export function pcVideoDayKeys(sessions) {
  const keys = new Set();
  for (const session of sessions) {
    if (session?.device === 'pc' && session.yt?.videoId && session.day) keys.add(videoDayKey(session.yt.videoId, session.day));
  }
  return keys;
}

/**
 * The estimated watch time of a video seen on the phone, in seconds: 30 s for a Short,
 * otherwise the video's duration capped at MAX_VIDEO_ESTIMATE_SEC. A video whose duration
 * the page does not give (a live stream, a missing badge) counts as the cap.
 */
export function estimatedDurationSec(video) {
  if (video.isShort) return SHORT_ESTIMATE_SEC;
  if (Number.isFinite(video.durationSec) && video.durationSec > 0) return Math.min(video.durationSec, MAX_VIDEO_ESTIMATE_SEC);
  return MAX_VIDEO_ESTIMATE_SEC;
}

/** Local noon of `YYYY-MM-DD`, in ms. */
function noonOf(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12, 0).getTime();
}

/** Local midnight at the start of `YYYY-MM-DD`, in ms. */
function midnightOf(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date).getTime();
}

/**
 * The session record of a video first seen on `video.day` by the read at `readAt`. A video
 * of today was watched before the read: it ends at `endAt` (the read, or the start of the
 * newer video the same read placed before it) and lasts its estimate, never before midnight.
 * A past day's starts at local noon: only the day is known.
 */
function videoToSession(video, readAt, today, endAt = readAt) {
  const { videoId, day } = video;
  const isToday = day === today;
  const lengthMs = estimatedDurationSec(video) * 1000;
  let start;
  let end;
  if (isToday) {
    const midnight = midnightOf(day);
    end = Math.max(Math.round(endAt), midnight);
    start = Math.max(end - lengthMs, midnight);
    if (end <= start) end = Math.min(start + lengthMs, Math.round(readAt));
  } else {
    start = noonOf(day);
    end = Math.min(start + lengthMs, nextLocalMidnight(start));
  }
  const url = video.isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`;
  return {
    id: `yt-${videoId}-${day}`,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day,
    device: 'phone',
    source: 'yt_account',
    url,
    domain: domainOf(url),
    title: video.title ?? '',
    mode: 'foreground',
    timePrecision: isToday ? 'approx' : 'day',
    estimated: true,
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
    yt: {
      videoId,
      channel: video.channel ?? null,
      channelUrl: null,
      isShort: Boolean(video.isShort),
      videoDurationSec: Number.isFinite(video.durationSec) && video.durationSec > 0 ? video.durationSec : null,
      watchedSec: null,
      maxPositionSec: null,
    },
    search: null,
    updatedAt: readAt,
  };
}

/**
 * The new phone sessions among the videos of a read made at `readAt` (spec B3b,
 * "Deduplica e salvataggio"). A video is skipped when the PC has a session of it on the
 * same day (`pcVideoDays`, `videoId|day` keys: it was watched on the PC), when its
 * `videoId|day` is already in `ytSeen` (an earlier read recorded it), when it appeared
 * earlier in the same list, and when its day is unknown (`day: null`, collectVideos never
 * guesses one). Every other video becomes a session `device: 'phone'`,
 * `source: 'yt_account'`, `estimated: true`, with the deterministic id `yt-<videoId>-<day>`
 * (PLAN.md invariant 9). Today's videos (`timePrecision: 'approx'`) were watched before the
 * read: in the page's order, newest first, the first ends at `readAt` and each next one ends
 * where the previous began, so none runs past the read and they do not overlap; none starts
 * before midnight. A past day's start at its local noon (`'day'`). The duration is
 * estimatedDurationSec, cut at midnight.
 */
export function decideNewSessions(videos, { pcVideoDays = [], ytSeen = [], readAt }) {
  const onPc = new Set(pcVideoDays);
  const seen = new Set(ytSeen);
  const today = localDay(readAt);
  const records = [];
  let todayEnd = readAt;
  for (const video of videos) {
    if (!video?.videoId || typeof video.day !== 'string') continue;
    const key = videoDayKey(video.videoId, video.day);
    if (onPc.has(key) || seen.has(key)) continue;
    seen.add(key);
    const record = videoToSession(video, readAt, today, todayEnd);
    if (video.day === today) todayEnd = record.start;
    records.push(record);
  }
  return records;
}

/** The sign-in state a YouTube page states in its configuration (ytcfg): `"LOGGED_IN":true` or `false`. */
const LOGGED_IN = /"LOGGED_IN"\s*:\s*(true|false)\b/;

/**
 * True when the response is Google's sign-in page, or a page served to a signed-out user.
 * A YouTube page says which in its configuration (`"LOGGED_IN"`), and that decides: every
 * YouTube page, the history of a signed-in user included, also carries the sign-in address
 * (`SIGNIN_URL`, `accounts.google.com/ServiceLogin...`), so a link to it decides only for a
 * page that does not say.
 */
export function isSignInPage(html, url) {
  if (typeof url === 'string' && url.startsWith('https://accounts.google.com/')) return true;
  if (typeof html !== 'string') return false;
  const stated = LOGGED_IN.exec(html);
  if (stated) return stated[1] === 'false';
  return html.includes('accounts.google.com/ServiceLogin');
}

/**
 * The videos of a history page read at `now` (`url` is the address the response came from,
 * after redirects), with `reason` null when there is at least one, otherwise why there is
 * none: 'signed-out', 'no-initial-data' (no ytInitialData in the HTML) or 'no-videos'.
 */
export function readHistoryPage(html, { url = null, now }) {
  const data = typeof html === 'string' ? extractInitialData(html) : null;
  const videos = data ? collectVideos(data, now) : [];
  if (videos.length > 0) return { videos, reason: null };
  if (isSignInPage(html, url)) return { videos, reason: 'signed-out' };
  return { videos, reason: data ? 'no-videos' : 'no-initial-data' };
}

/**
 * The warning state after a read at `readAt` that found `found` videos, given the start of
 * the current run of reads with none (`noVideosSince`, null when the last read found some).
 * The flag is set once that run has lasted NO_VIDEOS_WARNING_MS; a read with a video clears it.
 */
export function noVideosState({ noVideosSince, found, readAt }) {
  if (found > 0) return { noVideosSince: null, warning: false };
  const since = Number.isFinite(noVideosSince) ? Math.min(noVideosSince, readAt) : readAt;
  return { noVideosSince: since, warning: readAt - since >= NO_VIDEOS_WARNING_MS };
}

/**
 * The adapter (spec B3b, modes 1 and 2; mode 3 is not built): reads the history page on
 * the YT_HISTORY_SYNC_ALARM alarm.
 *
 * `store` gives `getMeta(key)`, `setMeta(key, value)`, `putSessions(records)` (the write
 * path every session goes through: privacy filter, classifier, ytSeen rows, summaries;
 * it resolves to the records it wrote),
 * `pcVideoKeys(days)` (the `videoId|day` keys of the PC's video sessions on those days) and
 * `seenKeys(keys)` (those of `keys` already in ytSeen). `request(url, init)` makes the
 * page request of mode 1; `now` is the clock.
 */
export function createYtHistorySync({ chrome, store, request, now = () => Date.now() }) {
  let queue = Promise.resolve();

  // Mode 1: the service worker asks for the page itself, with the browser's cookies.
  async function fromWorker(readAt) {
    let response;
    try {
      response = await request('https://www.youtube.com/feed/history', { credentials: 'include' });
    } catch {
      return { videos: [], reason: 'request-failed' };
    }
    if (!response.ok) return { videos: [], reason: `http-${response.status}` };
    return readHistoryPage(await response.text(), { url: response.url, now: readAt });
  }

  // Mode 2: the content script of an open YouTube tab asks for it from the page's origin.
  async function fromTab(readAt) {
    const tabs = await chrome.tabs.query({ url: YOUTUBE_TABS });
    // A discarded tab runs no script; a tab opened before the extension has none.
    const open = tabs.filter((tab) => Number.isInteger(tab.id) && !tab.discarded);
    if (open.length === 0) return { videos: [], reason: 'no-youtube-tab' };
    for (const tab of open) {
      let answer;
      try {
        answer = await chrome.tabs.sendMessage(tab.id, { type: YT_HISTORY_READ_MESSAGE });
      } catch {
        continue;
      }
      if (!answer) continue;
      if (!answer.ok) return { videos: [], reason: Number.isInteger(answer.status) ? `http-${answer.status}` : 'request-failed' };
      return readHistoryPage(answer.html, { url: answer.url ?? null, now: readAt });
    }
    return { videos: [], reason: 'no-content-script' };
  }

  async function write(videos, readAt) {
    const dated = videos.filter((video) => typeof video.day === 'string');
    if (dated.length === 0) return 0;
    const days = [...new Set(dated.map((video) => video.day))];
    const keys = [...new Set(dated.map((video) => videoDayKey(video.videoId, video.day)))];
    const [pcVideoDays, ytSeen] = await Promise.all([store.pcVideoKeys(days), store.seenKeys(keys)]);
    const records = decideNewSessions(videos, { pcVideoDays, ytSeen, readAt });
    if (records.length === 0) return 0;
    // The write's privacy filter may drop records; a store that does not say counts them all.
    const written = await store.putSessions(records);
    return Array.isArray(written) ? written.length : records.length;
  }

  async function read() {
    const readAt = now();
    const worker = await fromWorker(readAt);
    // Mode 2 only when mode 1 brought no video: a sign-in page, an error, an empty page.
    const tab = worker.videos.length > 0 ? null : await fromTab(readAt);
    const page = tab ?? worker;
    const found = page.videos.length;
    const written = found > 0 ? await write(page.videos, readAt) : 0;
    if (found > 0) await store.setMeta(LAST_YT_HISTORY_VIDEO_KEY, readAt);
    const state = noVideosState({ noVideosSince: await store.getMeta(YT_HISTORY_NO_VIDEOS_SINCE_KEY), found, readAt });
    await store.setMeta(YT_HISTORY_NO_VIDEOS_SINCE_KEY, state.noVideosSince);
    await store.setMeta(YT_HISTORY_WARNING_KEY, state.warning);
    const outcome = {
      at: readAt,
      mode: found === 0 ? null : tab ? 'tab' : 'worker',
      videos: found,
      written,
      reasons: { worker: worker.reason, tab: tab?.reason ?? null },
    };
    await store.setMeta(YT_HISTORY_LAST_READ_KEY, outcome);
    return outcome;
  }

  /**
   * Reads the history page (mode 1, then mode 2 when mode 1 found no video) and writes the
   * new phone sessions. Reads never run at the same time: a second one waits for the first.
   * Resolves to the outcome also stored in `meta.ytHistoryLastRead`:
   * `{ at, mode: 'worker' | 'tab' | null, videos, written, reasons: { worker, tab } }`,
   * where `reasons` says why each mode tried found no video (null when it found some or
   * did not run).
   */
  function run() {
    const result = queue.then(read, read);
    queue = result.catch(() => {});
    return result;
  }

  /** Creates the alarm unless it exists: Chrome may drop alarms on restart. */
  async function start() {
    if (!(await chrome.alarms.get(YT_HISTORY_SYNC_ALARM))) {
      await chrome.alarms.create(YT_HISTORY_SYNC_ALARM, { periodInMinutes: YT_HISTORY_SYNC_PERIOD_MIN });
    }
  }

  /**
   * Adds the alarm listener. Call it synchronously while the service worker script first
   * runs: Chrome only wakes a stopped worker for listeners added then.
   */
  function register() {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== YT_HISTORY_SYNC_ALARM) return undefined;
      return run().catch((error) => {
        console.error('Diario Attività: impossibile leggere la cronologia di YouTube.', error);
      });
    });
    return start();
  }

  return { register, run };
}
