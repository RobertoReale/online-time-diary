// YouTube content script (spec B2), which also reads the history page for the service
// worker when it asks (spec B3b, mode 2).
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

// --- Heartbeats ----------------------------------------------------------------------

/** While a video plays, a heartbeat goes out at least this often (spec B2). */
const HEARTBEAT_INTERVAL_MS = 15_000;

/** Seconds rounded to the millisecond, so heartbeats carry no float noise. */
function roundSec(sec) {
  return Math.round(sec * 1000) / 1000;
}

/** True for a `/shorts/<id>` URL. */
function isShortUrl(href) {
  try {
    return new URL(href).pathname.startsWith('/shorts/');
  } catch {
    return false;
  }
}

/** The page's `<video>`: `#movie_player video`, else `video.html5-main-video` (spec B2). */
function findPlayer(doc) {
  return doc.querySelector('#movie_player video') ?? doc.querySelector('video.html5-main-video');
}

/**
 * What a heartbeat reports about the page `doc` right now: `{ metadata, player, mode }`.
 * `player` is `{ playing, ended, ad, currentTime, durationSec }`; while an ad shows, the
 * element's position and duration are the ad's, so both are null.
 */
function snapshotPage(doc) {
  const video = findPlayer(doc);
  const ad = Boolean(doc.querySelector('#movie_player')?.classList.contains('ad-showing'));
  const finite = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
  const player = video
    ? {
        playing: !video.paused && !video.ended,
        ended: Boolean(video.ended),
        ad,
        currentTime: ad ? null : finite(video.currentTime),
        durationSec: ad ? null : finite(video.duration),
      }
    : { playing: false, ended: false, ad, currentTime: null, durationSec: null };
  return {
    metadata: readMetadata(doc),
    player,
    mode: computeMode(doc.visibilityState, doc.hasFocus()),
  };
}

/**
 * Decides when the content script tells the service worker about the current video
 * (spec B2, "Messaggi al service worker"). It never touches the page: the caller passes
 * the time and a `snapshotPage()` result, and `send(message)` delivers a heartbeat.
 *
 * - `navigate(nowMs, videoId, isShort, snapshot)`: the page now shows `videoId` (null
 *   when it is not a video). On a change, the previous video gets a last heartbeat with
 *   its unsent watched time, then the new one gets its first.
 * - `update(nowMs, snapshot, reason)`: `reason` is 'timer' (the 1 s timer), 'play',
 *   'pause', 'ended', 'player' (any other player event) or 'mode'. It feeds the watch
 *   counter and sends a heartbeat on play, pause and end, on a mode change, and every
 *   15 s while the video plays.
 *
 * `watchedDeltaSec` is the watched time since the previous heartbeat of the same video,
 * so a message that is lost loses at most 15 s.
 */
function createHeartbeatTracker({ send }) {
  let videoId = null;
  let isShort = false;
  let counter = null;
  let sentWatchedSec = 0;
  let lastSentMs = null;
  let lastSentMode = null;
  let lastSnapshot = null;

  function heartbeat(nowMs, snapshot, playing) {
    const watchedDeltaSec = roundSec(Math.max(0, counter.watchedSec - sentWatchedSec));
    sentWatchedSec += watchedDeltaSec;
    lastSentMs = nowMs;
    lastSentMode = snapshot.mode;
    send({
      type: 'yt-heartbeat',
      ts: nowMs,
      videoId,
      title: snapshot.metadata.title,
      channel: snapshot.metadata.channel,
      channelUrl: snapshot.metadata.channelUrl,
      isShort,
      videoDurationSec: snapshot.player.durationSec,
      currentTime: snapshot.player.currentTime,
      maxPositionSec: roundSec(counter.maxPositionSec),
      playing,
      mode: snapshot.mode,
      watchedDeltaSec,
    });
  }

  return {
    get videoId() {
      return videoId;
    },
    navigate(nowMs, nextVideoId, nextIsShort, snapshot) {
      if (nextVideoId === videoId) return;
      if (videoId !== null) {
        // The element may still hold the old video: count it up to now, then close it
        // with what the page said about it before it changed.
        counter.tick(nowMs, snapshot.player);
        heartbeat(nowMs, { ...lastSnapshot, mode: snapshot.mode }, false);
      }
      videoId = nextVideoId;
      isShort = Boolean(nextIsShort);
      counter = null;
      lastSnapshot = null;
      if (videoId === null) return;
      counter = createWatchCounter();
      sentWatchedSec = 0;
      counter.tick(nowMs, snapshot.player);
      lastSnapshot = snapshot;
      heartbeat(nowMs, snapshot, snapshot.player.playing);
    },
    update(nowMs, snapshot, reason) {
      if (videoId === null) return;
      if (reason === 'pause' || reason === 'ended') {
        // The video played until this very moment: count the part since the last tick,
        // which the next tick, seeing it stopped, would otherwise drop.
        counter.tick(nowMs, { ...snapshot.player, playing: true, ended: false });
      } else {
        counter.tick(nowMs, snapshot.player);
      }
      lastSnapshot = snapshot;
      const playing = snapshot.player.playing;
      if (
        reason === 'play' ||
        reason === 'pause' ||
        reason === 'ended' ||
        snapshot.mode !== lastSentMode ||
        (playing && nowMs - lastSentMs >= HEARTBEAT_INTERVAL_MS)
      ) {
        heartbeat(nowMs, snapshot, playing);
      }
    },
  };
}

// --- Start-up ----------------------------------------------------------------------

const PLAYER_EVENTS = ['play', 'playing', 'pause', 'ended', 'seeked', 'ratechange'];

/** The tracker reason of a player event: play, pause and end send a heartbeat at once. */
function reasonOfPlayerEvent(type) {
  return type === 'play' || type === 'pause' || type === 'ended' ? type : 'player';
}

/** The service worker's request for the history page (spec B3b, mode 2). */
const HISTORY_READ_MESSAGE = 'yt-history-read';

/**
 * Answers the service worker's HISTORY_READ_MESSAGE (spec B3b, mode 2): requests the
 * history page from this page's origin, with its cookies, and sends back
 * `{ ok, status, url, html }` (`html` empty unless ok), or `{ ok: false, status: null,
 * error }` when the request fails. Returns true for that message, which keeps the channel
 * open for the asynchronous answer, and false for any other. `request` defaults to the
 * page's own request function; node --test passes a fake.
 */
function answerHistoryRequest(message, sendResponse, request = globalThis.fetch) {
  if (message?.type !== HISTORY_READ_MESSAGE) return false;
  Promise.resolve()
    .then(() => request('https://www.youtube.com/feed/history', { credentials: 'include' }))
    .then(async (response) => {
      const html = response.ok ? await response.text() : '';
      sendResponse({ ok: response.ok, status: response.status, url: response.url, html });
    })
    .catch((error) => sendResponse({ ok: false, status: null, error: String(error?.message ?? error) }));
  return true;
}

/**
 * Wires the pure core to the live page (spec B2): YouTube's own navigation event plus a
 * check of `location.href` every second, the player's events, re-attached whenever the
 * `<video>` element changes, and a 1 s timer that feeds the watch counter.
 */
function start() {
  let timer = null;
  let attachedVideo = null;
  let lastHref = null;

  const tracker = createHeartbeatTracker({ send: sendToWorker });

  function sendToWorker(message) {
    // After the extension is reloaded or removed this page's script is orphaned:
    // chrome.runtime.id disappears and sendMessage throws. Stop quietly.
    if (!globalThis.chrome?.runtime?.id) return stop();
    try {
      // The promise rejects when no listener answers; a lost heartbeat costs at most 15 s.
      chrome.runtime.sendMessage(message)?.catch?.(() => {});
    } catch {
      stop();
    }
  }

  function onPlayerEvent(event) {
    tracker.update(Date.now(), snapshotPage(document), reasonOfPlayerEvent(event.type));
  }

  function attachPlayer() {
    const video = findPlayer(document);
    if (video === attachedVideo) return;
    for (const type of PLAYER_EVENTS) attachedVideo?.removeEventListener(type, onPlayerEvent);
    attachedVideo = video;
    for (const type of PLAYER_EVENTS) attachedVideo?.addEventListener(type, onPlayerEvent);
  }

  function checkNavigation() {
    const href = location.href;
    if (href === lastHref) return;
    lastHref = href;
    attachPlayer();
    tracker.navigate(Date.now(), videoIdFromUrl(href), isShortUrl(href), snapshotPage(document));
  }

  function onModeEvent() {
    tracker.update(Date.now(), snapshotPage(document), 'mode');
  }

  function onTimer() {
    checkNavigation();
    attachPlayer();
    tracker.update(Date.now(), snapshotPage(document), 'timer');
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    for (const type of PLAYER_EVENTS) attachedVideo?.removeEventListener(type, onPlayerEvent);
    attachedVideo = null;
    document.removeEventListener('yt-navigate-finish', checkNavigation);
    document.removeEventListener('visibilitychange', onModeEvent);
    window.removeEventListener('focus', onModeEvent);
    window.removeEventListener('blur', onModeEvent);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => answerHistoryRequest(message, sendResponse));
  document.addEventListener('yt-navigate-finish', checkNavigation);
  document.addEventListener('visibilitychange', onModeEvent);
  window.addEventListener('focus', onModeEvent);
  window.addEventListener('blur', onModeEvent);
  timer = setInterval(onTimer, 1000);
  checkNavigation();
}

// Only inside the extension: node --test and plain pages have no chrome.runtime.id.
if (globalThis.chrome?.runtime?.id) start();
