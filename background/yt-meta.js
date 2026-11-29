// Video metadata and the "seen" list of YouTube sessions (spec B2). Kept free of chrome.*
// and of the database: the service worker passes in the request function and stores what
// comes back, so node --test can drive all of it with stubs (tests/yt-meta.test.js).
//
// The oEmbed lookup is one of the only two requests the extension may make (PLAN.md
// invariant 1). It goes through the `fetchImpl` the caller passes, which the service
// worker restricts to this one endpoint.

/** The public oEmbed endpoint of YouTube (spec B2). */
export const OEMBED_ENDPOINT = 'https://www.youtube.com/oembed';

/** A video id: letters, digits, "-" and "_" (the same rule as content/youtube.js). */
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** True for a string that can be a YouTube video id. */
export function isVideoId(videoId) {
  return typeof videoId === 'string' && VIDEO_ID_PATTERN.test(videoId);
}

/** The oEmbed URL of a video, exactly as the spec writes it. */
export function oembedUrl(videoId) {
  return `${OEMBED_ENDPOINT}?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
}

/** The canonical page of a video: `/shorts/<id>` for a Short, `/watch?v=<id>` otherwise. */
export function videoUrl(videoId, isShort) {
  return isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`;
}

/** Trimmed text, or null when nothing is left or `value` is not a string. */
function text(value) {
  if (typeof value !== 'string') return null;
  return value.trim() || null;
}

/**
 * `{ title, channel, channelUrl }` from an oEmbed answer (`title`, `author_name`,
 * `author_url`), or null when it names neither a title nor a channel.
 */
export function parseOEmbed(json) {
  const meta = {
    title: text(json?.title),
    channel: text(json?.author_name),
    channelUrl: text(json?.author_url),
  };
  return meta.title || meta.channel ? meta : null;
}

/**
 * Asks oEmbed for the title and channel of `videoId`. `fetchImpl(url, init)` makes the
 * request (the global fetch in the service worker, a stub in the tests). Resolves to
 * `{ title, channel, channelUrl }`, or null when the id is not valid, the request fails
 * or the answer is not usable (a private or deleted video answers 401 or 404). It sends no
 * cookie: the lookup needs no account.
 */
export async function lookupOEmbed(videoId, { fetchImpl }) {
  if (!isVideoId(videoId)) return null;
  try {
    const response = await fetchImpl(oembedUrl(videoId), { credentials: 'omit' });
    if (!response?.ok) return null;
    return parseOEmbed(await response.json());
  } catch {
    return null;
  }
}

/** True when a title or a channel is still unknown, which is when oEmbed is asked. */
export function isMetaMissing(meta) {
  return !meta?.title || !meta?.channel;
}

/**
 * `meta` with its unknown `title`, `channel` and `channelUrl` taken from `extra`; known
 * values are kept. Either argument may be null.
 */
export function fillMeta(meta, extra) {
  return {
    title: meta?.title || extra?.title || null,
    channel: meta?.channel || extra?.channel || null,
    channelUrl: meta?.channelUrl || extra?.channelUrl || null,
  };
}

/**
 * The ytSeen rows of the session records `records` (spec B2): one `{ key, videoId, day }`
 * per YouTube video and local day, `key` being `<videoId>|<day>`. B3 uses them to skip
 * the account history's copy of a video already recorded on the PC.
 */
export function ytSeenEntries(records) {
  const entries = new Map();
  for (const record of records) {
    const videoId = record?.yt?.videoId;
    if (!videoId || !record.day) continue;
    const key = `${videoId}|${record.day}`;
    entries.set(key, { key, videoId, day: record.day });
  }
  return [...entries.values()];
}
