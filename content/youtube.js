// YouTube content script (spec B2).
//
// The top of this file is its pure core: plain function declarations that touch neither
// chrome.* nor the live page, so node --test can load the file with vm.runInNewContext
// (tests/helpers/load-content-script.js) and call them directly. The start-up at the
// bottom runs only inside the extension, where chrome.runtime.id exists.
//
// Content scripts cannot be ES modules: no import or export here (PLAN.md invariant 5).

/** A jump of `currentTime` larger than this is a seek, not playback (spec B2). */
const MAX_POSITION_STEP_SEC = 3;

const DOCUMENT_TITLE_SUFFIX = ' - YouTube';

/** A video id: letters, digits, "-" and "_". */
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The video id of a YouTube URL: the `v` parameter of `/watch`, or the `<id>` of
 * `/shorts/<id>`. Null for any other page, or when `href` is not a URL.
 */
function videoIdFromUrl(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  let id = null;
  if (url.pathname === '/watch') {
    id = url.searchParams.get('v');
  } else {
    const match = /^\/shorts\/([^/]+)\/?$/.exec(url.pathname);
    if (match) id = match[1];
  }
  return id && VIDEO_ID_PATTERN.test(id) ? id : null;
}

/** Trimmed text with runs of white space collapsed, or null when nothing is left. */
function cleanText(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean || null;
}

/** The video title inside a `document.title` like "Title - YouTube", or null. */
function titleFromDocumentTitle(documentTitle) {
  const title = cleanText(documentTitle);
  if (!title || !title.endsWith(DOCUMENT_TITLE_SUFFIX)) return null;
  return cleanText(title.slice(0, -DOCUMENT_TITLE_SUFFIX.length));
}

/**
 * `{ title, channel, channelUrl }` of the watch page `doc`: from the DOM first
 * (`ytd-watch-metadata h1`, `ytd-watch-metadata ytd-channel-name a`), then the title from
 * `document.title` without " - YouTube". A value that cannot be read is null; the service
 * worker fills the gaps later from oEmbed (task M2.3).
 */
function readMetadata(doc) {
  const heading = doc.querySelector('ytd-watch-metadata h1');
  const channelLink = doc.querySelector('ytd-watch-metadata ytd-channel-name a');
  const title = cleanText(heading?.textContent) ?? titleFromDocumentTitle(doc.title);
  const channel = cleanText(channelLink?.textContent);
  // The `href` property is already absolute in a page; the attribute may be relative.
  const channelUrl = channelLink ? cleanText(channelLink.href || channelLink.getAttribute('href')) : null;
  return { title, channel, channelUrl };
}

/**
 * The session mode (spec B2): 'foreground' when the tab is visible and the window has
 * the focus, otherwise 'background_audio'.
 */
function computeMode(visibilityState, hasFocus) {
  return visibilityState === 'visible' && hasFocus ? 'foreground' : 'background_audio';
}

/**
 * The watch accumulator of one video, fed by a timer of about one second (spec B2,
 * "Tempo guardato"). Each `tick(nowMs, { playing, ended, ad, currentTime })` reports the
 * player as it is at `nowMs` and returns the seconds it added.
 *
 * - `watchedSec` grows by the real time elapsed between two ticks only when both of
 *   them saw the video playing, not ended and with no ad: so time before a play, after a
 *   pause and during an ad never counts, and a missed tick cannot invent viewing.
 * - `maxPositionSec`, the furthest point reached, starts at the first `currentTime` seen
 *   outside an ad and then follows `currentTime` only in steps of at most 3 s past it:
 *   a seek forward is ignored, and playback beyond the seek point never drags it along.
 *   During an ad `currentTime` belongs to the ad, so it is not read.
 */
function createWatchCounter() {
  let watchedSec = 0;
  let maxPositionSec = null;
  let lastTickMs = null;
  let lastWatching = false;

  return {
    get watchedSec() {
      return watchedSec;
    },
    get maxPositionSec() {
      return maxPositionSec ?? 0;
    },
    tick(nowMs, { playing, ended, ad, currentTime } = {}) {
      const watching = Boolean(playing) && !ended && !ad;
      let addedSec = 0;
      if (watching && lastWatching && lastTickMs !== null && nowMs > lastTickMs) {
        addedSec = (nowMs - lastTickMs) / 1000;
        watchedSec += addedSec;
      }
      lastTickMs = nowMs;
      lastWatching = watching;

      if (!ad && Number.isFinite(currentTime) && currentTime >= 0) {
        if (maxPositionSec === null) {
          maxPositionSec = currentTime;
        } else if (currentTime > maxPositionSec && currentTime - maxPositionSec <= MAX_POSITION_STEP_SEC) {
          maxPositionSec = currentTime;
        }
      }
      return addedSec;
    },
  };
}

// --- Start-up ----------------------------------------------------------------------

/** Wires the pure core to the live page. The runtime itself is task M2.2. */
function start() {}

// Only inside the extension: node --test and plain pages have no chrome.runtime.id.
if (globalThis.chrome?.runtime?.id) start();
