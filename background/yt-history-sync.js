// Videos watched with the YouTube account on any device, read from the page
// https://www.youtube.com/feed/history (spec B3b, "Lettura della pagina").
//
// This file holds the pure part: it turns the page's HTML into a list of videos, each with
// the day of the section it sits in. It never touches chrome.* or the network: the caller
// passes the HTML and the clock, so node --test drives it with a hand-built page
// (tests/fixtures/feed-history-synthetic.html, tests/yt-history-parser.test.js).
//
// YouTube changes the structure of this page often (videoRenderer, lockupViewModel,
// reelItemRenderer, shortsLockupViewModel, ...), so the walk looks for what a video is
// made of, an id next to a title, and not for the names of the objects that hold it.

import { localDay } from '../shared/utils.js';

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
