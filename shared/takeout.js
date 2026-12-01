// Pure Google Takeout parsers (spec A2, PLAN.md task M9.2): which kind of file a text is,
// and the events each kind holds. Takeout translates folder names, file names and titles
// into the account's language, so nothing here looks at a file name or at title wording:
// kinds are recognised by their content, and searches and videos are read from URLs.
// Nothing here touches chrome.*, indexedDB, document or the network.

import { normalizeUrl, extractSearch, isIgnoredUrl } from './utils.js';

/** Leading verbs Takeout puts before a watched video's title ("Watched X"). */
const WATCH_VERBS = ['Watched ', 'Hai guardato '];

function parseUrl(url) {
  if (typeof url !== 'string' || url === '') return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isYouTubeHost(hostname) {
  const host = hostname.toLowerCase();
  return host === 'youtube.com' || host.endsWith('.youtube.com');
}

/**
 * The plain form of a Takeout watch link, matched without building a URL object: a watch
 * history can hold hundreds of thousands of records, and `new URL` is the slow part.
 */
const PLAIN_WATCH_LINK = /^https:\/\/(?:www\.|m\.|music\.)?youtube\.com\/watch\?v=([\w-]+)$/;

/**
 * The video id of a YouTube video link (`/watch?v=<id>` on youtube.com, m.youtube.com or
 * music.youtube.com, or `/shorts/<id>`), or null.
 */
function videoIdOf(url) {
  if (typeof url !== 'string') return null;
  const plain = PLAIN_WATCH_LINK.exec(url);
  if (plain) return plain[1];
  const parsed = parseUrl(url);
  if (!parsed || !isYouTubeHost(parsed.hostname)) return null;
  if (parsed.pathname === '/watch') return parsed.searchParams.get('v') || null;
  const shorts = /^\/shorts\/([^/]+)/.exec(parsed.pathname);
  return shorts ? shorts[1] : null;
}

/** 'yt-watch', 'yt-search', 'google-search' or null: which kind of link `url` is. */
function linkKind(url) {
  if (videoIdOf(url)) return 'yt-watch';
  const search = extractSearch(url);
  if (search?.engine === 'youtube') return 'yt-search';
  if (search?.engine === 'google') return 'google-search';
  return null;
}

/** True for a link to a YouTube channel page (`/channel/<id>`), what a subscription links to. */
function isChannelLink(url) {
  const parsed = parseUrl(url);
  return Boolean(parsed && isYouTubeHost(parsed.hostname) && parsed.pathname.startsWith('/channel/'));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** True for a record of a Takeout activity file: an object with a `header` and a `time`. */
function isActivityRecord(record) {
  return isObject(record) && typeof record.header === 'string' && typeof record.time === 'string';
}

/**
 * The kind of a Takeout file from its text, never from its name:
 * 'html' for an HTML export; 'chrome-history' for an object with a `Browser History` array;
 * for an array of activity records ('header', 'time', 'titleUrl'), 'yt-watch',
 * 'yt-search' or 'google-search' when more than half of the records that have a
 * `titleUrl` link to a YouTube video, a YouTube search or a Google search; 'unknown'
 * otherwise (not JSON, an empty array, any other shape).
 * A file of video links that also holds activities a watch history never does (YouTube
 * searches or channel pages, not ads, in at least ACTIVITY_LOG_SHARE of the linked
 * records) is 'yt-activity': "My Activity" → YouTube, see IGNORED_REASONS.
 */
export function detectTakeoutFile(text) {
  return readText(text).kind;
}

/**
 * `{ kind, json }` of a file's text: 'html', 'unknown' when it is not JSON, else the kind
 * of the parsed JSON (kindOfJson) with the JSON itself, so it is parsed only once.
 */
function readText(text) {
  if (typeof text !== 'string') return { kind: 'unknown', json: null };
  const trimmed = text.replace(/^﻿/, '').trimStart();
  if (trimmed.startsWith('<')) return { kind: 'html', json: null };
  let json;
  try {
    json = JSON.parse(trimmed);
  } catch {
    return { kind: 'unknown', json: null };
  }
  return { kind: kindOfJson(json), json };
}

/**
 * The share of the linked records that, as YouTube searches or channel pages, makes a file
 * of video links the activity log rather than the watch history. The owner's activity log
 * (PLAN.md task M9.5) had about 15%, the watch history none.
 */
const ACTIVITY_LOG_SHARE = 0.01;

/** The kind of a parsed Takeout file (see detectTakeoutFile). */
function kindOfJson(json) {
  if (isObject(json) && Array.isArray(json['Browser History'])) return 'chrome-history';
  if (!Array.isArray(json) || json.length === 0) return 'unknown';
  if (json.filter(isActivityRecord).length * 2 <= json.length) return 'unknown';

  const counts = { 'yt-watch': 0, 'yt-search': 0, 'google-search': 0 };
  let linked = 0;
  // Records of a YouTube activity log that a watch history never holds.
  let activityOnly = 0;
  for (const record of json) {
    if (!isActivityRecord(record) || typeof record.titleUrl !== 'string') continue;
    linked += 1;
    const kind = linkKind(record.titleUrl);
    if (kind) counts[kind] += 1;
    if (kind !== 'yt-watch' && !isAd(record) && (kind === 'yt-search' || isChannelLink(record.titleUrl))) activityOnly += 1;
  }
  for (const [kind, count] of Object.entries(counts)) {
    if (count * 2 <= linked) continue;
    if (kind === 'yt-watch' && activityOnly >= linked * ACTIVITY_LOG_SHARE) return 'yt-activity';
    return kind;
  }
  return 'unknown';
}

/** Epoch milliseconds of an activity record's ISO `time`, or null. */
function recordTime(record) {
  const ms = Date.parse(record.time);
  return Number.isFinite(ms) ? ms : null;
}

function isAd(record) {
  return (
    Array.isArray(record.details) &&
    record.details.some((detail) => typeof detail?.name === 'string' && detail.name.includes('Google Ads'))
  );
}

function stripWatchVerb(title) {
  if (typeof title !== 'string') return '';
  const verb = WATCH_VERBS.find((v) => title.startsWith(v));
  return verb ? title.slice(verb.length) : title;
}

/**
 * Watched videos of a `watch-history.json` array:
 * `{ kind: 'yt-watch', time, videoId, title, channel, channelUrl, music, sourceKey }`.
 * Records without a `titleUrl` (removed videos), ads (a `details[].name` containing
 * "Google Ads"), links that are not videos and records without a valid time are skipped.
 */
export function parseYtWatch(records) {
  const events = [];
  if (!Array.isArray(records)) return events;
  for (const record of records) {
    if (!isObject(record) || isAd(record)) continue;
    // A removed video has no titleUrl, hence no id.
    const videoId = videoIdOf(record.titleUrl);
    const time = recordTime(record);
    if (!videoId || time === null) continue;
    const subtitle = Array.isArray(record.subtitles) ? record.subtitles[0] : null;
    events.push({
      kind: 'yt-watch',
      time,
      videoId,
      title: stripWatchVerb(record.title),
      channel: typeof subtitle?.name === 'string' ? subtitle.name : null,
      channelUrl: typeof subtitle?.url === 'string' ? subtitle.url : null,
      music: record.header === 'YouTube Music',
      sourceKey: `yt-watch|${time}|${videoId}`,
    });
  }
  return events;
}

/** Search events of `records` whose `titleUrl` is a search of `engine`. */
function parseSearches(records, engine) {
  const events = [];
  if (!Array.isArray(records)) return events;
  for (const record of records) {
    if (!isObject(record)) continue;
    const search = extractSearch(record.titleUrl);
    if (search?.engine !== engine) continue;
    const time = recordTime(record);
    if (time === null) continue;
    events.push({
      kind: 'search',
      engine,
      query: search.query,
      time,
      sourceKey: `search|${time}|${engine}:${search.query}`,
    });
  }
  return events;
}

/**
 * YouTube searches of a `search-history.json` array:
 * `{ kind: 'search', engine: 'youtube', query, time, sourceKey }`, the query read from the
 * link's `search_query` parameter, never from the title.
 */
export function parseYtSearch(records) {
  return parseSearches(records, 'youtube');
}

/**
 * Google searches of a "Le mie attività" → Search array:
 * `{ kind: 'search', engine: 'google', query, time, sourceKey }`, the query read from the
 * link's `q` parameter. Visited results and other products' records are skipped.
 */
export function parseGoogleSearch(records) {
  return parseSearches(records, 'google');
}

/**
 * Visited pages of a Takeout Chrome history (`BrowserHistory.json`, or `History.json`), as
 * the parsed object: `{ kind: 'page', time, url, title, sourceKey }`, `time` from
 * `time_usec` (microseconds), `url` normalized. Pages never tracked (`isIgnoredUrl`) and
 * entries without a valid time are skipped.
 */
export function parseChromeHistory(json) {
  const events = [];
  const entries = isObject(json) ? json['Browser History'] : null;
  if (!Array.isArray(entries)) return events;
  for (const entry of entries) {
    if (!isObject(entry) || isIgnoredUrl(entry.url)) continue;
    const usec = Number(entry.time_usec);
    if (!Number.isFinite(usec) || usec <= 0) continue;
    const time = Math.floor(usec / 1000);
    const url = normalizeUrl(entry.url);
    events.push({
      kind: 'page',
      time,
      url,
      title: typeof entry.title === 'string' ? entry.title : '',
      sourceKey: `page|${time}|${url}`,
    });
  }
  return events;
}

/** The parser of each kind of file that holds events. */
const PARSERS = Object.freeze({
  'yt-watch': parseYtWatch,
  'yt-search': parseYtSearch,
  'google-search': parseGoogleSearch,
  'chrome-history': parseChromeHistory,
});

/** The kinds of file whose events are imported. */
export const IMPORTED_KINDS = Object.freeze(Object.keys(PARSERS));

/** Why a file of each other kind detectTakeoutFile gives is not imported. */
export const IGNORED_REASONS = Object.freeze({
  html: 'an HTML export: events are read from the JSON format only',
  // Verified on the owner's export (PLAN.md task M9.5): its likes, dislikes and shares
  // link to the video like a watch and differ from one only in the title's wording, which
  // Takeout translates; its watches and searches are the two history files' records.
  'yt-activity':
    'the YouTube activity log ("My Activity" → YouTube): likes and shares look like watches, and its watches and searches are in the watch and search histories',
  unknown: 'not a kind of file the import reads',
});

/**
 * A Takeout file's text read whole (PLAN.md task M9.4): `{ kind, events }`, `kind` as
 * detectTakeoutFile gives it and `events` what the parser of that kind finds (none for
 * 'html' and 'unknown'). The text is parsed as JSON once.
 */
export function readTakeoutFile(text) {
  const { kind, json } = readText(text);
  const parse = Object.hasOwn(PARSERS, kind) ? PARSERS[kind] : null;
  return { kind, events: parse ? parse(json) : [] };
}
