// Everything-style search engine for Online Time Diary (pure ES module, zero DOM/chrome/DB deps).
// Indexes all stored sessions (YouTube videos from Takeout, live PC playback, phone history sync,
// Chrome backfill, searches, and web pages) in memory once, builds both a deduplicated unique-video
// view and an individual-watch/session view, and evaluates rich Everything-style queries instantly.

import { DEFAULT_CATEGORY } from '../background/sessions.js';
import { LLM_CONTEXT_LINES, formatDuration } from '../background/journal.js';
import { localDay } from './utils.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ASCII_RE = /^[\x00-\x7f]*$/;

const MONTHS_IT = [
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

/** Italian labels for each indexed item kind. */
export const KIND_LABELS = Object.freeze({
  yt_video: 'Video',
  yt_short: 'Short',
  yt_music: 'YT Music',
  search_yt: 'Ricerca YT',
  search_google: 'Ricerca Google',
  search: 'Ricerca',
  page: 'Pagina',
});

/** Italian labels for session sources. */
export const SOURCE_LABELS = Object.freeze({
  takeout: 'Takeout',
  youtube: 'PC (live)',
  yt_account: 'Cronologia YT',
  chrome_sync: 'Sync telefono',
  backfill: 'Cronologia Chrome',
  tab: 'Scheda PC',
});

/** Italian labels for session devices. */
export const DEVICE_LABELS = Object.freeze({
  pc: 'PC',
  phone: 'Telefono',
  unknown: 'Sconosciuto',
});

/** Smart view ids supported by the Video Archive & Search page. */
export const SMART_VIEWS = Object.freeze([
  { id: 'yt_all', label: 'Tutti i video YouTube', videosOnly: true },
  { id: 'yt_video', label: 'Solo video (no Shorts)', videosOnly: true },
  { id: 'yt_short', label: 'Solo Shorts', videosOnly: true },
  { id: 'yt_music', label: 'YouTube Music', videosOnly: true },
  { id: 'rewatched', label: 'Rivisti più volte (≥2)', videosOnly: true },
  { id: 'recent_30d', label: 'Ultimi 30 giorni', videosOnly: true },
  { id: 'unclassified', label: 'Non classificati', videosOnly: false },
  { id: 'searches', label: 'Ricerche (YT + Google)', videosOnly: false },
  { id: 'all', label: 'Tutte le attività (web + YT)', videosOnly: false },
]);

/** Fold accents and case for fast diacritic-insensitive matching. */
export function fold(text) {
  const s = String(text ?? '');
  if (!s) return '';
  if (ASCII_RE.test(s)) return s.toLowerCase();
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Whether a session represents a YouTube video (regular, Short, or YouTube Music). */
export function isYoutubeVideoSession(session) {
  return Boolean(session?.yt?.videoId);
}

/** Whether a kind key belongs to a YouTube video. */
export function isYoutubeVideoKind(kind) {
  return kind === 'yt_video' || kind === 'yt_short' || kind === 'yt_music';
}

/** Classify a raw session record into one of the `KIND_LABELS` keys. */
export function classifySessionKind(session) {
  if (session?.yt?.videoId) {
    const domain = String(session.domain ?? '').toLowerCase();
    const url = String(session.url ?? '');
    if (domain === 'music.youtube.com' || /^https?:\/\/music\.youtube\.com\//i.test(url)) {
      return 'yt_music';
    }
    return session.yt.isShort ? 'yt_short' : 'yt_video';
  }
  if (session?.search?.query) {
    const engine = String(session.search.engine ?? '').toLowerCase();
    if (engine === 'youtube') return 'search_yt';
    if (engine === 'google') return 'search_google';
    return 'search';
  }
  return 'page';
}

/** Effective watch/activity seconds of a session (prefers real watchedSec when recorded). */
function effectiveDurationSec(session) {
  if (Number.isFinite(session?.yt?.watchedSec)) return Math.max(0, Math.round(session.yt.watchedSec));
  if (Number.isFinite(session?.durationSec) && session.durationSec >= 0) return Math.round(session.durationSec);
  if (Number.isFinite(session?.start) && Number.isFinite(session?.end) && session.end > session.start) {
    return Math.round((session.end - session.start) / 1000);
  }
  return 0;
}

/** Format `YYYY-MM` as `"novembre 2026"`. */
export function formatMonthLabel(ym) {
  if (!/^\d{4}-\d{2}$/.test(String(ym ?? ''))) return String(ym ?? '');
  const year = ym.slice(0, 4);
  const idx = Number(ym.slice(5, 7)) - 1;
  if (idx < 0 || idx > 11) return ym;
  return `${MONTHS_IT[idx]} ${year}`;
}

/** Format `YYYY-MM-DD` as `DD/MM/YYYY`. */
export function formatItalianDay(day) {
  const parts = String(day ?? '').split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : '';
}

/** Format local `HH:MM` from epoch ms. */
export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function safeHttpUrl(url) {
  const s = typeof url === 'string' ? url.trim() : '';
  return /^https?:\/\//i.test(s) ? s : '';
}

function canonicalVideoUrl(videoId, kind, fallbackUrl) {
  const safe = safeHttpUrl(fallbackUrl);
  if (safe) return safe;
  if (!videoId) return '';
  if (kind === 'yt_music') return `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  if (kind === 'yt_short') return `https://www.youtube.com/shorts/${encodeURIComponent(videoId)}`;
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

function normalizeChannelUrl(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/')) return `https://www.youtube.com${s}`;
  return '';
}

/**
 * Build an in-memory search index from raw `sessions` and optional cached `ytMeta` rows.
 *
 * Returns:
 * - `videoEntries`: deduplicated unique YouTube videos (1 row per `videoId`, newest watch first)
 * - `sessionEntries`: all individual sessions (newest first), with per-video `watchCount` attached
 * - `facets`: `{ videos, sessions }` — years/months tree, channels list, categories list, smart counts
 */
export function buildSearchIndex(sessions, { ytMeta = [], now = Date.now() } = {}) {
  const metaById = new Map();
  for (const row of Array.isArray(ytMeta) ? ytMeta : []) {
    if (row?.videoId) metaById.set(row.videoId, row);
  }

  // First pass: collect best metadata and watch stats per videoId so every session and
  // unique-video row benefits from the richest known title/channel/duration.
  const videoAgg = new Map();
  const rawList = Array.isArray(sessions) ? sessions : [];

  for (const s of rawList) {
    if (!s || typeof s !== 'object') continue;
    const videoId = typeof s.yt?.videoId === 'string' && s.yt.videoId ? s.yt.videoId : null;
    if (!videoId) continue;

    let agg = videoAgg.get(videoId);
    const cached = metaById.get(videoId);
    if (!agg) {
      agg = {
        videoId,
        title: typeof cached?.title === 'string' ? cached.title.trim() : '',
        channel: typeof cached?.channel === 'string' ? cached.channel.trim() : '',
        channelUrl: normalizeChannelUrl(cached?.channelUrl),
        kind: classifySessionKind(s),
        url: '',
        domain: '',
        category: DEFAULT_CATEGORY,
        latestStart: -Infinity,
        firstStart: Infinity,
        watchCount: 0,
        totalDurationSec: 0,
        videoDurationSec: null,
        hasMeasured: false,
        hasBackground: false,
        devices: new Set(),
        sources: new Set(),
        latestDevice: s.device || 'unknown',
        latestSource: s.source || 'takeout',
        latestTimePrecision: s.timePrecision || 'exact',
        days: new Set(),
        months: new Set(),
        years: new Set(),
        watchStarts: [],
        watchHours: new Set(),
        sessionIds: [],
      };
      videoAgg.set(videoId, agg);
    }

    const start = Number.isFinite(s.start) ? s.start : 0;
    const day = typeof s.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? s.day : localDay(start);
    const kind = classifySessionKind(s);
    const sec = effectiveDurationSec(s);
    const title = typeof s.title === 'string' ? s.title.trim() : '';
    const channel = typeof s.yt?.channel === 'string' ? s.yt.channel.trim() : '';
    const channelUrl = normalizeChannelUrl(s.yt?.channelUrl);

    agg.watchCount += 1;
    agg.totalDurationSec += sec;
    if (typeof s.id === 'string') agg.sessionIds.push(s.id);
    if (start > 0) {
      agg.watchStarts.push(start);
      if (start < agg.firstStart) agg.firstStart = start;
      if (s.timePrecision !== 'day') agg.watchHours.add(new Date(start).getHours());
    }
    if (day) {
      agg.days.add(day);
      agg.months.add(day.slice(0, 7));
      agg.years.add(day.slice(0, 4));
    }
    if (s.device) agg.devices.add(s.device);
    if (s.source) agg.sources.add(s.source);
    if (s.estimated !== true) agg.hasMeasured = true;
    if (s.mode === 'background_audio') agg.hasBackground = true;
    if (Number.isFinite(s.yt?.videoDurationSec) && s.yt.videoDurationSec > 0) {
      agg.videoDurationSec = Math.max(agg.videoDurationSec ?? 0, Math.round(s.yt.videoDurationSec));
    }

    // Prefer metadata from the newest watch that has it; fill blanks from any watch.
    if (start >= agg.latestStart) {
      agg.latestStart = start;
      agg.latestDevice = s.device || 'unknown';
      agg.latestSource = s.source || 'takeout';
      agg.latestTimePrecision = s.timePrecision || 'exact';
      agg.category = s.category || DEFAULT_CATEGORY;
      agg.kind = kind;
      agg.url = canonicalVideoUrl(videoId, kind, s.url);
      agg.domain = String(s.domain ?? (kind === 'yt_music' ? 'music.youtube.com' : 'youtube.com')).toLowerCase();
      if (title) agg.title = title;
      if (channel) agg.channel = channel;
      if (channelUrl) agg.channelUrl = channelUrl;
    } else {
      if (!agg.title && title) agg.title = title;
      if (!agg.channel && channel) agg.channel = channel;
      if (!agg.channelUrl && channelUrl) agg.channelUrl = channelUrl;
      if (!agg.url) agg.url = canonicalVideoUrl(videoId, kind, s.url);
    }
  }

  // Build deduplicated unique-video entries.
  const videoEntries = [];
  for (const agg of videoAgg.values()) {
    const lastWatched = Number.isFinite(agg.latestStart) ? agg.latestStart : 0;
    const firstWatched = Number.isFinite(agg.firstStart) ? agg.firstStart : lastWatched;
    const day = lastWatched > 0 ? localDay(lastWatched) : [...agg.days].sort().at(-1) ?? '';
    const ym = day ? day.slice(0, 7) : '';
    const year = day ? day.slice(0, 4) : '';
    const title = agg.title || agg.url || agg.videoId;
    const channel = agg.channel;
    const url = agg.url || canonicalVideoUrl(agg.videoId, agg.kind, '');
    const domain = agg.domain || (agg.kind === 'yt_music' ? 'music.youtube.com' : 'youtube.com');
    const devices = [...agg.devices];
    const sources = [...agg.sources];
    const hours = [...agg.watchHours];
    const years = [...agg.years].sort();
    const months = [...agg.months].sort();
    const days = [...agg.days].sort();

    videoEntries.push({
      id: `video:${agg.videoId}`,
      entryType: 'video',
      videoId: agg.videoId,
      title,
      channel,
      channelUrl: agg.channelUrl,
      url,
      domain,
      kind: agg.kind,
      category: agg.category || DEFAULT_CATEGORY,
      device: agg.latestDevice,
      devices,
      source: agg.latestSource,
      sources,
      start: lastWatched,
      end: lastWatched,
      firstWatched,
      lastWatched,
      day,
      ym,
      year,
      days,
      months,
      years,
      watchStarts: agg.watchStarts,
      hours,
      timePrecision: agg.latestTimePrecision,
      durationSec: agg.totalDurationSec,
      videoDurationSec: agg.videoDurationSec,
      watchCount: agg.watchCount,
      estimated: !agg.hasMeasured,
      background: agg.hasBackground,
      searchQuery: '',
      searchEngine: '',
      sessionIds: agg.sessionIds,
      titleFold: fold(title),
      channelFold: fold(channel),
      urlFold: fold(url),
      domainFold: fold(domain),
      categoryFold: fold(agg.category || DEFAULT_CATEGORY),
      videoIdFold: fold(agg.videoId),
      queryFold: '',
    });
  }
  videoEntries.sort((a, b) => b.start - a.start || (a.videoId < b.videoId ? -1 : a.videoId > b.videoId ? 1 : 0));

  // Build individual session entries.
  const sessionEntries = [];
  for (const s of rawList) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string') continue;
    const videoId = typeof s.yt?.videoId === 'string' && s.yt.videoId ? s.yt.videoId : '';
    const agg = videoId ? videoAgg.get(videoId) : null;
    const kind = classifySessionKind(s);
    const start = Number.isFinite(s.start) ? s.start : 0;
    const end = Number.isFinite(s.end) ? s.end : start;
    const day = typeof s.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? s.day : localDay(start);
    const ym = day ? day.slice(0, 7) : '';
    const year = day ? day.slice(0, 4) : '';
    const title =
      (typeof s.title === 'string' && s.title.trim()) ||
      agg?.title ||
      (typeof s.search?.query === 'string' && s.search.query.trim()) ||
      (typeof s.domain === 'string' && s.domain) ||
      (typeof s.url === 'string' && s.url) ||
      videoId;
    const channel = (typeof s.yt?.channel === 'string' && s.yt.channel.trim()) || agg?.channel || '';
    const channelUrl = normalizeChannelUrl(s.yt?.channelUrl) || agg?.channelUrl || '';
    const url = safeHttpUrl(s.url) || (videoId ? canonicalVideoUrl(videoId, kind, '') : '');
    const domain = String(s.domain ?? '').toLowerCase();
    const category = s.category || DEFAULT_CATEGORY;
    const device = s.device || 'unknown';
    const source = s.source || 'tab';
    const searchQuery = typeof s.search?.query === 'string' ? s.search.query.trim() : '';
    const searchEngine = typeof s.search?.engine === 'string' ? s.search.engine.toLowerCase() : '';
    const timePrecision = s.timePrecision || 'exact';
    const hours = timePrecision !== 'day' && start > 0 ? [new Date(start).getHours()] : [];

    sessionEntries.push({
      id: s.id,
      entryType: 'session',
      videoId,
      title,
      channel,
      channelUrl,
      url,
      domain,
      kind,
      category,
      device,
      devices: [device],
      source,
      sources: [source],
      start,
      end,
      firstWatched: start,
      lastWatched: start,
      day,
      ym,
      year,
      days: day ? [day] : [],
      months: ym ? [ym] : [],
      years: year ? [year] : [],
      watchStarts: start > 0 ? [start] : [],
      hours,
      timePrecision,
      durationSec: effectiveDurationSec(s),
      videoDurationSec: Number.isFinite(s.yt?.videoDurationSec) ? Math.round(s.yt.videoDurationSec) : (agg?.videoDurationSec ?? null),
      watchCount: agg ? agg.watchCount : 1,
      estimated: s.estimated === true,
      background: s.mode === 'background_audio',
      searchQuery,
      searchEngine,
      sessionIds: [s.id],
      titleFold: fold(title),
      channelFold: fold(channel),
      urlFold: fold(url),
      domainFold: fold(domain),
      categoryFold: fold(category),
      videoIdFold: fold(videoId),
      queryFold: fold(searchQuery),
    });
  }
  sessionEntries.sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const facets = buildFacets(videoEntries, sessionEntries, now);
  return { videoEntries, sessionEntries, facets };
}

function buildFacets(videoEntries, sessionEntries, now) {
  const recent30Cutoff = now - 30 * DAY_MS;

  // Smart view counts (video views count unique videos; non-video views count sessions).
  const smartCounts = {
    yt_all: videoEntries.length,
    yt_video: 0,
    yt_short: 0,
    yt_music: 0,
    rewatched: 0,
    recent_30d: 0,
    unclassified: 0,
    searches: 0,
    all: sessionEntries.length,
  };

  const videoYears = new Map(); // year -> { year, count, months: Map<ym, count> }
  const videoChannels = new Map(); // channel -> { channel, channelUrl, videoCount, watchCount, totalSec }
  const videoCategories = new Map(); // category -> count

  for (const v of videoEntries) {
    if (v.kind === 'yt_video') smartCounts.yt_video += 1;
    else if (v.kind === 'yt_short') smartCounts.yt_short += 1;
    else if (v.kind === 'yt_music') smartCounts.yt_music += 1;
    if (v.watchCount >= 2) smartCounts.rewatched += 1;
    if (v.lastWatched >= recent30Cutoff) smartCounts.recent_30d += 1;

    for (const y of v.years) {
      if (!videoYears.has(y)) videoYears.set(y, { year: y, count: 0, months: new Map() });
      videoYears.get(y).count += 1;
    }
    for (const ym of v.months) {
      const y = ym.slice(0, 4);
      const bucket = videoYears.get(y);
      if (bucket) bucket.months.set(ym, (bucket.months.get(ym) ?? 0) + 1);
    }

    if (v.channel) {
      let ch = videoChannels.get(v.channel);
      if (!ch) {
        ch = { channel: v.channel, channelFold: v.channelFold, channelUrl: v.channelUrl, videoCount: 0, watchCount: 0, totalSec: 0 };
        videoChannels.set(v.channel, ch);
      }
      ch.videoCount += 1;
      ch.watchCount += v.watchCount;
      ch.totalSec += v.durationSec;
      if (!ch.channelUrl && v.channelUrl) ch.channelUrl = v.channelUrl;
    }

    videoCategories.set(v.category, (videoCategories.get(v.category) ?? 0) + 1);
  }

  const sessionYears = new Map();
  const sessionCategories = new Map();
  const sessionDomains = new Map();

  for (const s of sessionEntries) {
    if (s.category === DEFAULT_CATEGORY) smartCounts.unclassified += 1;
    if (s.kind === 'search_yt' || s.kind === 'search_google' || s.kind === 'search') smartCounts.searches += 1;

    if (s.year) {
      if (!sessionYears.has(s.year)) sessionYears.set(s.year, { year: s.year, count: 0, months: new Map() });
      const yb = sessionYears.get(s.year);
      yb.count += 1;
      if (s.ym) yb.months.set(s.ym, (yb.months.get(s.ym) ?? 0) + 1);
    }
    sessionCategories.set(s.category, (sessionCategories.get(s.category) ?? 0) + 1);
    if (s.domain) sessionDomains.set(s.domain, (sessionDomains.get(s.domain) ?? 0) + 1);
  }

  const formatYears = (map) =>
    [...map.values()]
      .sort((a, b) => (a.year < b.year ? 1 : a.year > b.year ? -1 : 0))
      .map((y) => ({
        year: y.year,
        count: y.count,
        months: [...y.months.entries()]
          .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
          .map(([ym, count]) => ({ ym, label: formatMonthLabel(ym), count })),
      }));

  const channels = [...videoChannels.values()].sort(
    (a, b) => b.videoCount - a.videoCount || b.watchCount - a.watchCount || b.totalSec - a.totalSec || compareIt(a.channel, b.channel),
  );

  const formatCategories = (map) =>
    [...map.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count || compareIt(a.category, b.category));

  const domains = [...sessionDomains.entries()]
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || compareIt(a.domain, b.domain))
    .slice(0, 40);

  return {
    smartCounts,
    channels,
    videos: {
      years: formatYears(videoYears),
      categories: formatCategories(videoCategories),
    },
    sessions: {
      years: formatYears(sessionYears),
      categories: formatCategories(sessionCategories),
      domains,
    },
  };
}

// --- Everything-style query parser -----------------------------------------------------

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wildcardToRegexSource(text) {
  let out = '';
  for (const ch of text) {
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else out += escapeRegExp(ch);
  }
  return out;
}

function buildTextMatcher(rawValue, { matchCase = false, wholeWord = false, isRegex = false } = {}) {
  const flags = matchCase ? '' : 'i';
  if (isRegex) {
    try {
      const re = new RegExp(rawValue, flags);
      return { kind: 'regex', regex: re, highlight: re };
    } catch (err) {
      return { error: `Espressione regolare non valida "${rawValue}": ${err.message}` };
    }
  }
  const hasWildcard = rawValue.includes('*') || rawValue.includes('?');
  if (hasWildcard) {
    const src = wildcardToRegexSource(matchCase ? rawValue : fold(rawValue));
    const bounded = wholeWord ? `\\b(?:${src})\\b` : src;
    try {
      const re = new RegExp(bounded, flags);
      return { kind: 'wildcard', regex: re, folded: !matchCase, highlight: re };
    } catch (err) {
      return { error: `Pattern non valido "${rawValue}": ${err.message}` };
    }
  }
  if (wholeWord) {
    const target = matchCase ? rawValue : fold(rawValue);
    const escaped = escapeRegExp(target);
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}_])(${escaped})(?:$|[^\\p{L}\\p{N}_])`, `${flags}u`);
    return { kind: 'wholeWord', regex: re, needle: target, folded: !matchCase, highlight: target };
  }
  const needle = matchCase ? rawValue : fold(rawValue);
  return { kind: 'substring', needle, folded: !matchCase, highlight: needle };
}

function matchAgainst(matcher, rawText, foldedText) {
  if (!rawText && !foldedText) return false;
  if (matcher.kind === 'regex') return matcher.regex.test(rawText);
  const text = matcher.folded ? foldedText : rawText;
  if (matcher.kind === 'wildcard' || matcher.kind === 'wholeWord') {
    return matcher.regex.test(text);
  }
  return text.includes(matcher.needle);
}

function parseDateBound(raw, nowMs) {
  const s = fold(String(raw ?? '').trim());
  if (!s) return null;
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0).getTime();
  const endOfToday = startOfToday + DAY_MS - 1;
  if (s === 'today' || s === 'oggi') return { start: startOfToday, end: endOfToday };
  if (s === 'yesterday' || s === 'ieri') return { start: startOfToday - DAY_MS, end: startOfToday - 1 };
  if (s === 'week' || s === 'settimana') return { start: nowMs - 7 * DAY_MS, end: endOfToday };
  if (s === 'month' || s === 'mese') return { start: nowMs - 30 * DAY_MS, end: endOfToday };
  if (s === 'year' || s === 'anno') return { start: nowMs - 365 * DAY_MS, end: endOfToday };

  const relDays = s.match(/^(\d+)(?:d|g|gg)$/);
  if (relDays) return { start: nowMs - Number(relDays[1]) * DAY_MS, end: endOfToday };
  const relMonths = s.match(/^(\d+)m$/);
  if (relMonths) return { start: nowMs - Number(relMonths[1]) * 30 * DAY_MS, end: endOfToday };
  const relYears = s.match(/^(\d+)(?:y|a)$/);
  if (relYears) return { start: nowMs - Number(relYears[1]) * 365 * DAY_MS, end: endOfToday };

  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) {
    const [, y, m, d] = ymd.map(Number);
    return {
      start: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
      end: new Date(y, m - 1, d, 23, 59, 59, 999).getTime(),
    };
  }
  const ym = s.match(/^(\d{4})-(\d{1,2})$/);
  if (ym) {
    const [, y, m] = ym.map(Number);
    return {
      start: new Date(y, m - 1, 1, 0, 0, 0, 0).getTime(),
      end: new Date(y, m, 0, 23, 59, 59, 999).getTime(),
    };
  }
  const yOnly = s.match(/^(\d{4})$/);
  if (yOnly) {
    const y = Number(yOnly[1]);
    return {
      start: new Date(y, 0, 1, 0, 0, 0, 0).getTime(),
      end: new Date(y, 11, 31, 23, 59, 59, 999).getTime(),
    };
  }
  return null;
}

function parseNumericExpr(raw, unitMultiplier = () => 1) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;

  const rangeMatch = s.match(/^(\d+(?:\.\d+)?)\s*([a-z]*)\s*(?:-|\.\.)\s*(\d+(?:\.\d+)?)\s*([a-z]*)$/);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]) * unitMultiplier(rangeMatch[2] || rangeMatch[4]);
    const b = Number(rangeMatch[3]) * unitMultiplier(rangeMatch[4] || rangeMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) return { op: 'range', min: Math.min(a, b), max: Math.max(a, b) };
  }

  const cmpMatch = s.match(/^(<=|>=|<|>|=)?\s*(\d+(?:\.\d+)?)\s*([a-z]*)$/);
  if (!cmpMatch) return null;
  const val = Number(cmpMatch[2]) * unitMultiplier(cmpMatch[3]);
  if (!Number.isFinite(val)) return null;
  return { op: cmpMatch[1] ?? '=', value: val };
}

function durationUnitSeconds(unit) {
  switch (unit) {
    case 's':
    case 'sec':
      return 1;
    case 'h':
    case 'ora':
    case 'ore':
      return 3600;
    case 'm':
    case 'min':
    case '':
    default:
      return 60;
  }
}

function matchNumeric(value, expr) {
  if (!Number.isFinite(value)) return false;
  switch (expr.op) {
    case '=':
      return value === expr.value;
    case '>':
      return value > expr.value;
    case '>=':
      return value >= expr.value;
    case '<':
      return value < expr.value;
    case '<=':
      return value <= expr.value;
    case 'range':
      return value >= expr.min && value <= expr.max;
    default:
      return false;
  }
}

function parseHourExpr(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const range = s.match(/^(\d{1,2})\s*(?:-|–|\.\.)\s*(\d{1,2})$/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (a >= 0 && a <= 23 && b >= 0 && b <= 24) return { op: 'window', start: a, end: b };
    return null;
  }
  const cmp = s.match(/^(<=|>=|<|>|=)?\s*(\d{1,2})$/);
  if (!cmp) return null;
  const h = Number(cmp[2]);
  if (h < 0 || h > 23) return null;
  return { op: cmp[1] ?? '=', value: h };
}

function matchHour(hours, expr) {
  if (!Array.isArray(hours) || hours.length === 0) return false;
  if (expr.op === 'window') {
    const { start, end } = expr;
    if (start < end) return hours.some((h) => h >= start && h < end);
    return hours.some((h) => h >= start || h < end);
  }
  return hours.some((h) => matchNumeric(h, expr));
}

function matchTypeAlias(item, alias) {
  switch (fold(alias)) {
    case 'youtube':
    case 'yt':
      return isYoutubeVideoKind(item.kind);
    case 'video':
    case 'videos':
    case 'yt_video':
      return item.kind === 'yt_video';
    case 'short':
    case 'shorts':
    case 'yt_short':
      return item.kind === 'yt_short';
    case 'music':
    case 'musica':
    case 'yt_music':
      return item.kind === 'yt_music';
    case 'search':
    case 'searches':
    case 'ricerca':
    case 'ricerche':
      return item.kind === 'search_yt' || item.kind === 'search_google' || item.kind === 'search';
    case 'yt_search':
    case 'search_yt':
    case 'ricerca_yt':
      return item.kind === 'search_yt';
    case 'google':
    case 'search_google':
    case 'ricerca_google':
      return item.kind === 'search_google';
    case 'page':
    case 'pages':
    case 'pagina':
    case 'pagine':
    case 'web':
      return item.kind === 'page';
    case 'background':
    case 'bg':
    case 'sottofondo':
      return item.background === true;
    case 'estimated':
    case 'stima':
    case 'stimata':
    case 'stime':
      return item.estimated === true;
    case 'measured':
    case 'exact':
    case 'misurata':
    case 'misurato':
    case 'reale':
      return item.estimated !== true;
    case 'rewatched':
    case 'rivisto':
    case 'rivisti':
    case 'multi':
      return item.watchCount >= 2;
    case 'unclassified':
    case 'nonclassificato':
    case 'non_classificato':
      return item.category === DEFAULT_CATEGORY;
    case 'nochannel':
    case 'senzacanale':
    case 'senza_canale':
      return isYoutubeVideoKind(item.kind) && !item.channel;
    default:
      return fold(item.kind) === fold(alias);
  }
}

function matchDeviceAlias(item, alias) {
  const a = fold(alias);
  let target = a;
  if (a === 'telefono' || a === 'mobile' || a === 'cellulare') target = 'phone';
  else if (a === 'sconosciuto' || a === 'passato') target = 'unknown';
  return item.devices.includes(target) || item.device === target;
}

function matchSourceAlias(item, alias) {
  const a = fold(alias);
  let target = a;
  if (a === 'live' || a === 'yt') target = 'youtube';
  else if (a === 'account' || a === 'cronologia_yt') target = 'yt_account';
  else if (a === 'sync' || a === 'telefono') target = 'chrome_sync';
  else if (a === 'chrome' || a === 'cronologia') target = 'backfill';
  else if (a === 'scheda') target = 'tab';
  return item.sources.includes(target) || item.source === target;
}

/** Tokenize query string respecting quotes, negated prefixes (`!`, `-`), and `|` / `OR` separators. */
function tokenize(raw, { regexMode = false } = {}) {
  const tokens = [];
  let i = 0;
  const s = String(raw ?? '');
  const n = s.length;

  while (i < n) {
    while (i < n && /\s/.test(s[i])) i++;
    if (i >= n) break;

    if (s[i] === '|') {
      tokens.push({ kind: 'or' });
      i++;
      continue;
    }

    let negated = false;
    if ((s[i] === '!' || s[i] === '-') && i + 1 < n && !/\s/.test(s[i + 1])) {
      negated = true;
      i++;
    }

    let value = '';
    let inQuotes = false;
    let isQuoted = false;
    const startsWithQuote = s[i] === '"';
    while (i < n) {
      const ch = s[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
        isQuoted = true;
        i++;
        continue;
      }
      if (!inQuotes && /\s/.test(ch)) break;
      value += ch;
      i++;
    }

    if (value !== '' || isQuoted) {
      if (!negated && !isQuoted && value === 'OR') {
        tokens.push({ kind: 'or' });
      } else if (!negated && !isQuoted && !regexMode && !/^regex:/i.test(value) && value.includes('|')) {
        const parts = value.split('|').filter(Boolean);
        if (parts.length > 1) tokens.push({ kind: 'or_group', parts });
        else if (parts.length === 1) {
          tokens.push({ kind: 'term', negated: false, raw: parts[0], quoted: false, startsWithQuote: false });
        }
      } else {
        tokens.push({ kind: 'term', negated, raw: value, quoted: isQuoted, startsWithQuote });
      }
    }
  }
  return tokens;
}

const FIELD_PREFIX_RE =
  /^(title|titolo|name|channel|canale|ch|url|id|video|vid|site|domain|host|sito|cat|category|categoria|query|ricerca|type|kind|tipo|is|device|dispositivo|dev|source|fonte|after|since|dal|before|until|al|date|data|year|anno|hour|ora|ore|dur|duration|durata|views|count|volte|visite|regex):(.*)$/i;

function compileSingleTerm(rawValue, { negated = false, startsWithQuote = false, matchCase, wholeWord, regex, now, highlightTerms }) {
  let field = 'any';
  let value = rawValue;
  if (!startsWithQuote) {
    const fieldMatch = rawValue.match(FIELD_PREFIX_RE);
    if (fieldMatch) {
      field = fieldMatch[1].toLowerCase();
      value = fieldMatch[2];
    }
  }
  if (value === '' && field !== 'any') return { term: null, error: null };

  if (field === 'type' || field === 'kind' || field === 'tipo' || field === 'is') {
    return { term: { kind: 'type', alias: value, negated }, error: null };
  }
  if (field === 'device' || field === 'dispositivo' || field === 'dev') {
    return { term: { kind: 'device', alias: value, negated }, error: null };
  }
  if (field === 'source' || field === 'fonte') {
    return { term: { kind: 'source', alias: value, negated }, error: null };
  }
  if (
    field === 'after' ||
    field === 'since' ||
    field === 'dal' ||
    field === 'before' ||
    field === 'until' ||
    field === 'al' ||
    field === 'date' ||
    field === 'data' ||
    field === 'year' ||
    field === 'anno'
  ) {
    const bounds = parseDateBound(value, now);
    if (!bounds) return { term: null, error: null };
    const op =
      field === 'after' || field === 'since' || field === 'dal'
        ? 'after'
        : field === 'before'
          ? 'before'
          : field === 'until' || field === 'al'
            ? 'until'
            : 'date';
    return { term: { kind: 'date', op, bounds, negated }, error: null };
  }
  if (field === 'hour' || field === 'ora' || field === 'ore') {
    const expr = parseHourExpr(value);
    return { term: expr ? { kind: 'hour', expr, negated } : null, error: null };
  }
  if (field === 'dur' || field === 'duration' || field === 'durata') {
    const expr = parseNumericExpr(value, durationUnitSeconds);
    return { term: expr ? { kind: 'duration', expr, negated } : null, error: null };
  }
  if (field === 'views' || field === 'count' || field === 'volte' || field === 'visite') {
    const expr = parseNumericExpr(value);
    return { term: expr ? { kind: 'views', expr, negated } : null, error: null };
  }

  const useRegex = field === 'regex' || regex;
  const matcher = buildTextMatcher(value, { matchCase, wholeWord, isRegex: useRegex });
  if (matcher.error) return { term: null, error: matcher.error };

  let target = 'any';
  if (field === 'title' || field === 'titolo' || field === 'name') target = 'title';
  else if (field === 'channel' || field === 'canale' || field === 'ch') target = 'channel';
  else if (field === 'url') target = 'url';
  else if (field === 'id' || field === 'video' || field === 'vid') target = 'videoId';
  else if (field === 'site' || field === 'domain' || field === 'host' || field === 'sito') target = 'domain';
  else if (field === 'cat' || field === 'category' || field === 'categoria') target = 'category';
  else if (field === 'query' || field === 'ricerca') target = 'query';

  if (!negated && matcher.highlight && (target === 'any' || target === 'title' || target === 'channel' || target === 'query')) {
    highlightTerms.push(matcher.highlight);
  }
  return { term: { kind: 'text', target, matcher, negated }, error: null };
}

/**
 * Parse an Everything-style query string into OR-of-AND clauses, highlight terms, and any error.
 */
export function parseSearchQuery(raw, { matchCase = false, wholeWord = false, regex = false, now = Date.now() } = {}) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { clauses: [], highlightTerms: [], hasQuery: false, error: null };

  const tokens = tokenize(trimmed, { regexMode: regex });
  const clauses = [[]];
  const highlightTerms = [];

  for (const token of tokens) {
    if (token.kind === 'or') {
      if (clauses[clauses.length - 1].length > 0) clauses.push([]);
      continue;
    }
    const currentClause = clauses[clauses.length - 1];
    if (token.kind === 'or_group') {
      const subTerms = [];
      for (const part of token.parts) {
        const compiled = compileSingleTerm(part, { matchCase, wholeWord, regex, now, highlightTerms });
        if (compiled.error) return { clauses: [], highlightTerms: [], hasQuery: true, error: compiled.error };
        if (compiled.term) subTerms.push(compiled.term);
      }
      if (subTerms.length > 0) currentClause.push({ kind: 'or_group', terms: subTerms, negated: false });
      continue;
    }
    if (!token.raw) continue;
    const compiled = compileSingleTerm(token.raw, {
      negated: token.negated,
      startsWithQuote: token.startsWithQuote,
      matchCase,
      wholeWord,
      regex,
      now,
      highlightTerms,
    });
    if (compiled.error) return { clauses: [], highlightTerms: [], hasQuery: true, error: compiled.error };
    if (compiled.term) currentClause.push(compiled.term);
  }

  const nonEmptyClauses = clauses.filter((c) => c.length > 0);
  return {
    clauses: nonEmptyClauses,
    highlightTerms,
    hasQuery: nonEmptyClauses.length > 0,
    error: null,
  };
}

function scoreFieldMatch(rawText, foldedText, matcher, matchCase, { exact, prefix, word, sub }) {
  if (matcher.kind === 'substring' || matcher.kind === 'wholeWord') {
    const hay = matchCase ? rawText : foldedText;
    if (hay === matcher.needle) return exact;
    if (hay.startsWith(matcher.needle)) return prefix;
    if (matcher.kind === 'wholeWord') return word;
    const escaped = escapeRegExp(matcher.needle);
    if (new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}(?:$|[^\\p{L}\\p{N}_])`, 'u').test(hay)) {
      return word;
    }
  }
  return sub;
}

function matchDateTerm(item, term) {
  const starts = item.watchStarts.length > 0 ? item.watchStarts : item.start > 0 ? [item.start] : [];
  if (starts.length === 0) return false;
  if (term.op === 'after') return starts.some((ts) => ts >= term.bounds.start);
  if (term.op === 'before') return starts.some((ts) => ts < term.bounds.start);
  if (term.op === 'until') return starts.some((ts) => ts <= term.bounds.end);
  return starts.some((ts) => ts >= term.bounds.start && ts <= term.bounds.end);
}

function matchDomain(item, matcher) {
  if (!item.domain) return false;
  if (matcher.kind === 'substring') {
    const needle = matcher.needle.replace(/^www\./, '');
    return item.domainFold === needle || item.domainFold.endsWith(`.${needle}`) || item.domainFold.includes(needle);
  }
  return matchAgainst(matcher, item.domain, item.domainFold);
}

function evaluateTerm(item, term, matchCase) {
  let matched = false;
  let score = 0;

  if (term.kind === 'or_group') {
    let bestScore = 0;
    for (const sub of term.terms) {
      const res = evaluateTerm(item, sub, matchCase);
      if (res.matched) {
        matched = true;
        if (res.score > bestScore) bestScore = res.score;
      }
    }
    return { matched, score: bestScore };
  } else if (term.kind === 'type') {
    matched = matchTypeAlias(item, term.alias);
    score = matched ? 10 : 0;
  } else if (term.kind === 'device') {
    matched = matchDeviceAlias(item, term.alias);
    score = matched ? 6 : 0;
  } else if (term.kind === 'source') {
    matched = matchSourceAlias(item, term.alias);
    score = matched ? 6 : 0;
  } else if (term.kind === 'date') {
    matched = matchDateTerm(item, term);
    score = matched ? 8 : 0;
  } else if (term.kind === 'hour') {
    matched = matchHour(item.hours, term.expr);
    score = matched ? 6 : 0;
  } else if (term.kind === 'duration') {
    matched = matchNumeric(item.durationSec, term.expr);
    score = matched ? 6 : 0;
  } else if (term.kind === 'views') {
    matched = matchNumeric(item.watchCount, term.expr);
    score = matched ? 8 : 0;
  } else if (term.kind === 'text') {
    const m = term.matcher;
    if (term.target === 'title') {
      matched = matchAgainst(m, item.title, item.titleFold);
      if (matched) score = scoreFieldMatch(item.title, item.titleFold, m, matchCase, { exact: 100, prefix: 65, word: 45, sub: 25 });
    } else if (term.target === 'channel') {
      matched = matchAgainst(m, item.channel, item.channelFold);
      if (matched) score = scoreFieldMatch(item.channel, item.channelFold, m, matchCase, { exact: 60, prefix: 40, word: 30, sub: 22 });
    } else if (term.target === 'url') {
      matched = matchAgainst(m, item.url, item.urlFold);
      if (matched) score = 12;
    } else if (term.target === 'videoId') {
      matched = matchAgainst(m, item.videoId, item.videoIdFold);
      if (matched) score = 80;
    } else if (term.target === 'domain') {
      matched = matchDomain(item, m);
      if (matched) score = 18;
    } else if (term.target === 'category') {
      matched = matchAgainst(m, item.category, item.categoryFold);
      if (matched) score = 16;
    } else if (term.target === 'query') {
      matched = matchAgainst(m, item.searchQuery, item.queryFold);
      if (matched) score = 30;
    } else {
      if (matchAgainst(m, item.title, item.titleFold)) {
        matched = true;
        score = Math.max(score, scoreFieldMatch(item.title, item.titleFold, m, matchCase, { exact: 100, prefix: 65, word: 45, sub: 25 }));
      }
      if (item.channel && matchAgainst(m, item.channel, item.channelFold)) {
        matched = true;
        score = Math.max(score, scoreFieldMatch(item.channel, item.channelFold, m, matchCase, { exact: 55, prefix: 38, word: 28, sub: 20 }));
      }
      if (item.searchQuery && matchAgainst(m, item.searchQuery, item.queryFold)) {
        matched = true;
        score = Math.max(score, 26);
      }
      if (item.videoId && matchAgainst(m, item.videoId, item.videoIdFold)) {
        matched = true;
        score = Math.max(score, 75);
      }
      if (item.domain && matchAgainst(m, item.domain, item.domainFold)) {
        matched = true;
        score = Math.max(score, 14);
      }
      if (item.url && matchAgainst(m, item.url, item.urlFold)) {
        matched = true;
        score = Math.max(score, 8);
      }
    }
  }

  if (term.negated) {
    return { matched: !matched, score: 0 };
  }
  return { matched, score };
}

// --- Filtering, sorting, grouping ------------------------------------------------------

const collator = new Intl.Collator('it', { sensitivity: 'base', numeric: true });
function compareIt(a, b) {
  return collator.compare(String(a ?? ''), String(b ?? ''));
}

function matchSmartView(item, viewId, nowMs) {
  switch (viewId) {
    case 'yt_all':
      return isYoutubeVideoKind(item.kind);
    case 'yt_video':
      return item.kind === 'yt_video';
    case 'yt_short':
      return item.kind === 'yt_short';
    case 'yt_music':
      return item.kind === 'yt_music';
    case 'rewatched':
      return isYoutubeVideoKind(item.kind) && item.watchCount >= 2;
    case 'recent_30d':
      return isYoutubeVideoKind(item.kind) && item.lastWatched >= nowMs - 30 * DAY_MS;
    case 'unclassified':
      return item.category === DEFAULT_CATEGORY;
    case 'searches':
      return item.kind === 'search_yt' || item.kind === 'search_google' || item.kind === 'search';
    case 'all':
    default:
      return true;
  }
}

function sortItems(items, sortBy, sortDir, hasQuery) {
  const dir = sortDir === 'asc' ? 1 : -1;
  if (sortBy === 'relevance') {
    if (hasQuery) {
      items.sort((a, b) => {
        if (b._score !== a._score) return (b._score - a._score) * -dir;
        if (b.start !== a.start) return b.start - a.start;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    } else {
      items.sort((a, b) => {
        if (a.start !== b.start) return (a.start - b.start) * dir;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    }
    return;
  }

  items.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'date':
        cmp = a.start - b.start;
        break;
      case 'title':
        cmp = a.titleFold < b.titleFold ? -1 : a.titleFold > b.titleFold ? 1 : 0;
        break;
      case 'channel': {
        const ca = a.channelFold || a.domainFold;
        const cb = b.channelFold || b.domainFold;
        cmp = ca < cb ? -1 : ca > cb ? 1 : 0;
        break;
      }
      case 'category':
        cmp = a.categoryFold < b.categoryFold ? -1 : a.categoryFold > b.categoryFold ? 1 : 0;
        break;
      case 'duration':
        cmp = a.durationSec - b.durationSec;
        break;
      case 'views':
        cmp = a.watchCount - b.watchCount;
        break;
      case 'device':
        cmp = (a.device ?? '').localeCompare(b.device ?? '');
        break;
      case 'source':
        cmp = (a.source ?? '').localeCompare(b.source ?? '');
        break;
      default:
        cmp = a.start - b.start;
    }
    if (cmp !== 0) return cmp * dir;
    if (b.start !== a.start) return b.start - a.start;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function groupMeta(item, groupBy) {
  switch (groupBy) {
    case 'channel':
      return {
        key: item.channel || item.domain || '__none__',
        label: item.channel || (isYoutubeVideoKind(item.kind) ? '(senza canale)' : item.domain || '(senza sito)'),
      };
    case 'year':
      return { key: item.year || '0000', label: item.year || 'Anno sconosciuto' };
    case 'month':
      return { key: item.ym || '0000-00', label: item.ym ? formatMonthLabel(item.ym) : 'Mese sconosciuto' };
    case 'day':
      return { key: item.day || '0000-00-00', label: item.day ? formatItalianDay(item.day) : 'Giorno sconosciuto' };
    case 'category':
      return { key: item.category || DEFAULT_CATEGORY, label: item.category || DEFAULT_CATEGORY };
    case 'device':
      return { key: item.device || 'unknown', label: DEVICE_LABELS[item.device] ?? 'Sconosciuto' };
    case 'source':
      return { key: item.source || 'unknown', label: SOURCE_LABELS[item.source] ?? item.source ?? 'Altro' };
    default:
      return { key: 'all', label: 'Tutti' };
  }
}

function buildGroups(items, groupBy) {
  if (!groupBy || groupBy === 'none') return [];
  const map = new Map();
  for (const item of items) {
    const { key, label } = groupMeta(item, groupBy);
    let g = map.get(key);
    if (!g) {
      g = { key, label, count: 0, totalDurationSec: 0, items: [] };
      map.set(key, g);
    }
    g.items.push(item);
    g.count += 1;
    g.totalDurationSec += item.durationSec;
  }
  const groups = [...map.values()];
  if (groupBy === 'year' || groupBy === 'month' || groupBy === 'day') {
    groups.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  } else {
    groups.sort((a, b) => b.count - a.count || b.totalDurationSec - a.totalDurationSec || compareIt(a.label, b.label));
  }
  return groups;
}

/**
 * Filter, score, sort, and optionally group indexed items against an Everything-style query
 * and sidebar/toolbar facets.
 */
export function searchItems(entries, rawQuery = '', options = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const {
    matchCase = false,
    wholeWord = false,
    regex = false,
    smartView = 'yt_all',
    scopeYear = null,
    scopeMonth = null,
    scopeChannel = null,
    scopeCategory = null,
    deviceFilter = 'all',
    sourceFilter = 'all',
    onlyMeasured = false,
    onlyRewatched = false,
    sortBy = 'relevance',
    sortDir = 'desc',
    groupBy = 'none',
    now = Date.now(),
  } = options;

  const parsed = parseSearchQuery(rawQuery, { matchCase, wholeWord, regex, now });
  if (parsed.error) {
    const elapsedMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    return {
      results: [],
      groups: [],
      totalMatches: 0,
      totalWatches: 0,
      uniqueVideoCount: 0,
      totalDurationSec: 0,
      highlightTerms: [],
      error: parsed.error,
      elapsedMs,
    };
  }

  const scopeChannelFold = scopeChannel ? fold(scopeChannel) : null;
  const matched = [];
  let totalWatches = 0;
  let totalDurationSec = 0;
  const uniqueVideos = new Set();

  for (const item of Array.isArray(entries) ? entries : []) {
    if (!matchSmartView(item, smartView, now)) continue;
    if (scopeMonth && !item.months.includes(scopeMonth)) continue;
    else if (!scopeMonth && scopeYear && !item.years.includes(scopeYear)) continue;
    if (scopeChannelFold && item.channelFold !== scopeChannelFold) continue;
    if (scopeCategory && item.category !== scopeCategory) continue;
    if (deviceFilter && deviceFilter !== 'all' && !item.devices.includes(deviceFilter)) continue;
    if (sourceFilter && sourceFilter !== 'all' && !item.sources.includes(sourceFilter)) continue;
    if (onlyMeasured && item.estimated) continue;
    if (onlyRewatched && item.watchCount < 2) continue;

    let score = 0;
    if (parsed.hasQuery) {
      let anyClauseMatched = false;
      let bestScore = 0;
      for (const clause of parsed.clauses) {
        let clauseOk = true;
        let clauseScore = 0;
        for (const term of clause) {
          const res = evaluateTerm(item, term, matchCase);
          if (!res.matched) {
            clauseOk = false;
            break;
          }
          clauseScore += res.score;
        }
        if (clauseOk) {
          anyClauseMatched = true;
          if (clauseScore > bestScore) bestScore = clauseScore;
        }
      }
      if (!anyClauseMatched) continue;
      score = bestScore;
    }

    const row = parsed.hasQuery ? { ...item, _score: score } : item;
    matched.push(row);
    totalDurationSec += item.durationSec;
    totalWatches += item.entryType === 'video' ? item.watchCount : 1;
    if (item.videoId) uniqueVideos.add(item.videoId);
  }

  sortItems(matched, sortBy, sortDir, parsed.hasQuery);
  const groups = buildGroups(matched, groupBy);
  const elapsedMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);

  return {
    results: matched,
    groups,
    totalMatches: matched.length,
    totalWatches,
    uniqueVideoCount: uniqueVideos.size,
    totalDurationSec,
    highlightTerms: parsed.highlightTerms,
    error: null,
    elapsedMs,
  };
}

// --- Safe highlighting -----------------------------------------------------------------

/**
 * Split `text` into `{ text, hit }` segments for safe `<mark>` rendering (never innerHTML).
 * Supports diacritic-folded substring terms as well as regex/wildcard terms.
 */
export function highlightParts(text, highlightTerms = [], matchCase = false) {
  const source = String(text ?? '');
  if (!source || !Array.isArray(highlightTerms) || highlightTerms.length === 0) {
    return source ? [{ text: source, hit: false }] : [];
  }

  const ranges = [];
  let foldedMap = null;

  const ensureFolded = () => {
    if (foldedMap !== null) return foldedMap;
    let folded = '';
    const starts = [];
    const ends = [];
    let origPos = 0;
    for (const ch of source) {
      const chLen = ch.length;
      const f = fold(ch);
      for (let k = 0; k < f.length; k++) {
        folded += f[k];
        starts.push(origPos);
        ends.push(origPos + chLen);
      }
      origPos += chLen;
    }
    foldedMap = { folded, starts, ends };
    return foldedMap;
  };

  for (const term of highlightTerms) {
    if (!term) continue;
    if (term instanceof RegExp) {
      const flags = term.flags.includes('g') ? term.flags : `${term.flags}g`;
      let re;
      try {
        re = new RegExp(term.source, flags);
      } catch {
        continue;
      }
      let match;
      let guard = 0;
      while ((match = re.exec(source)) !== null && guard < 100) {
        guard += 1;
        if (match[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        ranges.push([match.index, match.index + match[0].length]);
      }
      continue;
    }
    const needle = String(term);
    if (!needle) continue;
    if (matchCase) {
      let idx = source.indexOf(needle);
      while (idx !== -1) {
        ranges.push([idx, idx + needle.length]);
        idx = source.indexOf(needle, idx + needle.length);
      }
    } else {
      const { folded, starts, ends } = ensureFolded();
      const foldedNeedle = fold(needle);
      if (!foldedNeedle) continue;
      let idx = folded.indexOf(foldedNeedle);
      while (idx !== -1) {
        const startOrig = starts[idx];
        const endOrig = ends[idx + foldedNeedle.length - 1];
        if (startOrig !== undefined && endOrig !== undefined) {
          ranges.push([startOrig, endOrig]);
        }
        idx = folded.indexOf(foldedNeedle, idx + foldedNeedle.length);
      }
    }
  }

  if (ranges.length === 0) return [{ text: source, hit: false }];
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = ranges[i];
    if (cur[0] <= prev[1]) {
      if (cur[1] > prev[1]) prev[1] = cur[1];
    } else {
      merged.push(cur);
    }
  }

  const parts = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) parts.push({ text: source.slice(cursor, start), hit: false });
    if (end > start) parts.push({ text: source.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < source.length) parts.push({ text: source.slice(cursor), hit: false });
  return parts;
}

// --- Exports ---------------------------------------------------------------------------

function csvCell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatIsoDate(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '';
}

/**
 * Export search results in `'csv'`, `'json'`, `'markdown'`, or `'llm'`.
 * Never truncates results.
 */
export function exportSearchResults(items, format = 'csv', { query = '', mode = 'videos', now = Date.now() } = {}) {
  const list = Array.isArray(items) ? items : [];

  if (format === 'json') {
    return `${JSON.stringify(
      {
        exportedAt: new Date(now).toISOString(),
        mode,
        query,
        count: list.length,
        items: list.map((item) => ({
          id: item.id,
          videoId: item.videoId || null,
          title: item.title,
          channel: item.channel || null,
          category: item.category,
          kind: item.kind,
          watchCount: item.watchCount,
          durationSec: item.durationSec,
          day: item.day,
          lastWatched: formatIsoDate(item.lastWatched),
          firstWatched: formatIsoDate(item.firstWatched),
          devices: item.devices,
          sources: item.sources,
          estimated: item.estimated,
          url: item.url,
        })),
      },
      null,
      2,
    )}\n`;
  }

  if (format === 'markdown') {
    if (list.length === 0) return '';
    return `${list
      .map((item) => {
        const label = (item.title || item.url || '(senza titolo)').replace(/[\[\]]/g, '\\$&');
        const link = item.url ? `[${label}](${item.url})` : label;
        const meta = [
          item.channel || item.domain || null,
          item.day ? formatItalianDay(item.day) : null,
          item.entryType === 'video' && item.watchCount > 1 ? `visto ${item.watchCount} volte` : null,
          item.durationSec > 0 ? formatDuration(item.durationSec) : null,
        ].filter(Boolean);
        return `- ${link}${meta.length ? ` — ${meta.join(' · ')}` : ''}`;
      })
      .join('\n')}\n`;
  }

  if (format === 'llm') {
    const totalSec = list.reduce((sum, i) => sum + (i.durationSec ?? 0), 0);
    const lines = [
      ...LLM_CONTEXT_LINES,
      '',
      '# Risultati ricerca archivio YouTube e attività',
      query ? `Query: ${query}` : 'Query: (tutti)',
      `Modalità: ${mode === 'videos' ? 'video unici' : 'tutte le visualizzazioni'} · Risultati: ${list.length} · Tempo: ${formatDuration(totalSec)}`,
      '',
    ];
    for (const item of list) {
      const datePart = item.day || '';
      const where = item.channel || item.domain || '';
      const countPart = item.entryType === 'video' && item.watchCount > 1 ? ` · ×${item.watchCount}` : '';
      const durPart = item.durationSec > 0 ? ` (${formatDuration(item.durationSec)})` : '';
      lines.push(`- ${datePart} · ${KIND_LABELS[item.kind] ?? item.kind} · ${item.category}${where ? ` · ${where}` : ''} — "${item.title}"${countPart}${durPart}`);
    }
    return `${lines.join('\n')}\n`;
  }

  // Default: UTF-8 BOM CSV with CRLF line endings
  const header = [
    'titolo',
    'canale',
    'sito',
    'categoria',
    'tipo',
    'volte_visto',
    'ultima_data',
    'prima_data',
    'durata_sec',
    'dispositivo',
    'fonte',
    'stimata',
    'video_id',
    'url',
  ];
  const rows = [header.join(',')];
  for (const item of list) {
    const devices = item.devices.map((d) => DEVICE_LABELS[d] ?? d).join('; ');
    const sources = item.sources.map((s) => SOURCE_LABELS[s] ?? s).join('; ');
    rows.push(
      [
        csvCell(item.title),
        csvCell(item.channel),
        csvCell(item.domain),
        csvCell(item.category),
        csvCell(KIND_LABELS[item.kind] ?? item.kind),
        csvCell(item.watchCount),
        csvCell(item.day),
        csvCell(item.firstWatched > 0 ? localDay(item.firstWatched) : ''),
        csvCell(item.durationSec),
        csvCell(devices),
        csvCell(sources),
        csvCell(item.estimated ? 'sì' : 'no'),
        csvCell(item.videoId),
        csvCell(item.url),
      ].join(','),
    );
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

// --- URL query state helpers -----------------------------------------------------------

const VALID_MODES = new Set(['videos', 'sessions']);
const VALID_VIEWS = new Set(SMART_VIEWS.map((v) => v.id));
const VALID_SORTS = new Set(['relevance', 'date', 'title', 'channel', 'category', 'duration', 'views', 'device', 'source']);
const VALID_GROUPS = new Set(['none', 'channel', 'year', 'month', 'day', 'category', 'device', 'source']);

/** Parse URL search params of `search.html?...` into initial UI state. */
export function parseSearchParams(searchStr) {
  const params = new URLSearchParams(String(searchStr ?? '').replace(/^\?/, ''));
  const view = params.get('view');
  const mode = params.get('mode');
  const sort = params.get('sort');
  const dir = params.get('dir');
  const group = params.get('group');
  const year = params.get('year');
  const month = params.get('month');
  const device = params.get('device');
  const source = params.get('source');

  const smartView = VALID_VIEWS.has(view) ? view : 'yt_all';
  const defaultMode = smartView === 'all' || smartView === 'searches' || smartView === 'unclassified' ? 'sessions' : 'videos';

  return {
    q: params.get('q') ?? '',
    mode: VALID_MODES.has(mode) ? mode : defaultMode,
    smartView,
    scopeYear: /^\d{4}$/.test(year ?? '') ? year : null,
    scopeMonth: /^\d{4}-\d{2}$/.test(month ?? '') ? month : null,
    scopeChannel: params.get('channel') || null,
    scopeCategory: params.get('cat') || null,
    deviceFilter: device && ['pc', 'phone', 'unknown'].includes(device) ? device : 'all',
    sourceFilter: source && Object.hasOwn(SOURCE_LABELS, source) ? source : 'all',
    onlyMeasured: params.get('measured') === '1',
    onlyRewatched: params.get('rewatched') === '1',
    sortBy: VALID_SORTS.has(sort) ? sort : 'relevance',
    sortDir: dir === 'asc' || dir === 'desc' ? dir : 'desc',
    groupBy: VALID_GROUPS.has(group) ? group : 'none',
  };
}

/** Serialize UI state back to a compact `search.html` query string (without leading `?`). */
export function buildSearchParams(state) {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.smartView && state.smartView !== 'yt_all') params.set('view', state.smartView);
  const expectedDefaultMode =
    state.smartView === 'all' || state.smartView === 'searches' || state.smartView === 'unclassified' ? 'sessions' : 'videos';
  if (state.mode && state.mode !== expectedDefaultMode) params.set('mode', state.mode);
  if (state.scopeMonth) params.set('month', state.scopeMonth);
  else if (state.scopeYear) params.set('year', state.scopeYear);
  if (state.scopeChannel) params.set('channel', state.scopeChannel);
  if (state.scopeCategory) params.set('cat', state.scopeCategory);
  if (state.deviceFilter && state.deviceFilter !== 'all') params.set('device', state.deviceFilter);
  if (state.sourceFilter && state.sourceFilter !== 'all') params.set('source', state.sourceFilter);
  if (state.onlyMeasured) params.set('measured', '1');
  if (state.onlyRewatched) params.set('rewatched', '1');
  if (state.sortBy && state.sortBy !== 'relevance') params.set('sort', state.sortBy);
  if (state.sortDir && state.sortDir !== 'desc') params.set('dir', state.sortDir);
  if (state.groupBy && state.groupBy !== 'none') params.set('group', state.groupBy);
  return params.toString();
}

/**
 * Translate an Esplora view state (`{ filters }`) into a `search.html?...` relative URL so the
 * user can jump from Esplora directly to the Everything-style full search without retyping.
 */
export function exploreStateToSearchUrl(exploreState) {
  const f = exploreState?.filters ?? {};
  const tokens = [];
  if (f.text) tokens.push(f.text);
  if (f.site) tokens.push(`sito:${f.site}`);
  if (f.period === 'oggi') tokens.push('data:oggi');
  else if (f.period === 'ieri') tokens.push('data:ieri');
  else if (f.period === '7giorni') tokens.push('dal:7d');
  else if (f.period === '30giorni') tokens.push('dal:30d');
  else {
    if (f.from) tokens.push(`dal:${f.from}`);
    if (f.to) tokens.push(`al:${f.to}`);
  }
  if (f.hourFrom != null || f.hourTo != null) {
    tokens.push(`ore:${f.hourFrom ?? 0}-${f.hourTo ?? 24}`);
  }
  if (f.minDurationSec != null && f.minDurationSec > 0) {
    tokens.push(`durata:>=${Math.round(f.minDurationSec)}s`);
  }

  let smartView = 'all';
  let mode = 'sessions';
  if (f.type === 'video') {
    smartView = 'yt_video';
    mode = 'videos';
  } else if (f.type === 'short') {
    smartView = 'yt_short';
    mode = 'videos';
  } else if (f.type === 'ricerca') {
    smartView = 'searches';
    mode = 'sessions';
  } else if (f.type === 'pagina') {
    smartView = 'all';
    mode = 'sessions';
    tokens.push('tipo:pagina');
  } else if (f.channel) {
    smartView = 'yt_all';
    mode = 'videos';
  }

  const query = buildSearchParams({
    q: tokens.join(' ').trim(),
    mode,
    smartView,
    scopeChannel: f.channel || null,
    scopeCategory: f.category || null,
    deviceFilter: f.device || 'all',
  });
  return query ? `search.html?${query}` : 'search.html';
}
