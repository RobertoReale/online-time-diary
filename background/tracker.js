// The PC tab tracker (spec B1): the chrome.* adapter around the pure "current activity"
// logic of sessions.js. It decides, from the live state of Chrome, what the one current
// activity is (the active tab of the focused window, or an audible tab while Chrome is in
// the background), keeps it in chrome.storage.session and writes its session records.
//
// Chrome stops the service worker after about 30 s without events (spec, "Vincoli di
// Manifest V3"), so nothing important lives only in memory (PLAN.md invariant 4): the
// activity is in storage and the periodic save is the `checkpoint` alarm. chrome and the
// database are passed in by service-worker.js, which lets node --test drive the tracker
// with a fake chrome (tests/tracker.test.js).
//
// YouTube videos (spec B2) are recorded from the content script's heartbeats, next to the
// tab activity and not in its place: one video activity per tab, keyed
// `yt:<videoId>:<mode>`. A video playing in a hidden or unfocused tab and the page in
// front are both recorded, as sessions that overlap in time (README, "Differences from
// the spec"); the tab activity never covers a /watch or /shorts page (invariant 11).

import {
  DEFAULT_MIN_SEC,
  openActivity,
  activityKey,
  checkpoint,
  closeActivity,
  resumeAfterWake,
  WAKE_GAP_MS,
} from './sessions.js';
import { fillMeta, isMetaMissing, isVideoId, videoUrl } from './yt-meta.js';
import { BACKUP_REMINDER_BADGE } from './backup.js';
import { isIgnoredUrl, youtubePageInfo, youtubeTitle } from '../shared/utils.js';
import { DEFAULT_PRIVACY_SETTINGS, normalizePrivacySettings, privacyRule } from '../shared/privacy.js';

/** Name of the periodic save alarm (spec, "Come nasce una sessione", point 3). */
export const CHECKPOINT_ALARM = 'checkpoint';

/** The alarm period: 30 s, the shortest chrome.alarms allows. */
export const CHECKPOINT_PERIOD_MIN = 0.5;

/** Seconds without input after which Chrome reports the user as idle (spec B1). */
export const IDLE_DETECTION_SEC = 60;

/** Badge shown on the extension icon while recording is paused (spec B1, "Pausa"). */
export const PAUSE_BADGE = 'II';

/**
 * The text of the icon's badge: "II" while recording is paused, the backup reminder when
 * it is due (spec B7, "Backup"), nothing otherwise. The pause takes precedence.
 */
export function badgeText({ paused, backupDue }) {
  if (paused) return PAUSE_BADGE;
  return backupDue ? BACKUP_REMINDER_BADGE : '';
}

// chrome.storage keys. The session area holds the current activity, as the spec asks;
// Chrome empties it when the browser closes or the extension is reloaded or updated, so
// the activity is also copied to the local area, which lets runtime.onStartup and
// onInstalled close an activity that was open when Chrome closed (README, "Differences
// from the spec").
const ACTIVITY_KEY = 'currentActivity';
const BADGE_KEY = 'badgeShown';
const IDLE_OVERRIDE_KEY = 'idleOverride';
const VIDEOS_KEY = 'videoActivities';

/** The message type of the content script's heartbeats (content/youtube.js). */
export const YT_HEARTBEAT_MESSAGE = 'yt-heartbeat';

/**
 * A playing video whose content script has sent nothing for this long is gone (the tab
 * froze, the extension was reloaded under it): it is closed at its last heartbeat. Chrome
 * slows the timers of hidden tabs to about one a minute, which stays well below this.
 */
export const STALE_HEARTBEAT_MS = WAKE_GAP_MS;

/** How much a heartbeat's watched time may exceed the real time since the previous one. */
const DELTA_SLACK_SEC = 2;

const IDLE_STATES = ['active', 'idle', 'locked'];

/** True for a YouTube video page, whose sessions only the content script creates (invariant 11). */
export function isYouTubeVideoPage(url) {
  const info = youtubePageInfo(url);
  if (!info) return false;
  if (info.kind === 'watch' || info.kind === 'shorts') return true;
  // A bare /watch or /shorts path, without a video id, is still not the tracker's.
  return /^\/(watch|shorts)(\/|$)/.test(new URL(url).pathname);
}

/**
 * The activity data of a tab (`{ url, title, mode }`, the shape openActivity takes), or
 * null when the tab is not recorded by the tracker: ignored pages (spec B1, "Da
 * ignorare"; `file://` unless `privacy.trackFile`), blacklisted domains (B7: the write
 * filter would drop them anyway, and this way their address is not even kept as the
 * current activity) and YouTube videos (invariant 11). Other YouTube pages get their
 * readable title ("YouTube · home", "YouTube · ricerca: <testo>").
 */
export function tabActivityData(tab, mode = 'foreground', privacy = DEFAULT_PRIVACY_SETTINGS) {
  const url = tab?.url;
  if (isIgnoredUrl(url, { ignoreFile: !privacy.trackFile }) || isYouTubeVideoPage(url)) return null;
  if (privacyRule(url, privacy) === 'blacklist') return null;
  const title = youtubeTitle(youtubePageInfo(url)) ?? tab.title ?? '';
  return { url, title, mode };
}

/** True when an activity with `data` continues `activity` instead of replacing it. */
function sameActivity(activity, data) {
  return activity.key === activityKey(data) && activity.data.mode === data.mode;
}

// --- YouTube video activities (spec B2) ----------------------------------------------
//
// A video activity is a sessions.js activity plus: `tabId`; `playing`, what its last
// heartbeat said; `reportedAt`, when that heartbeat arrived; `creditSec`, watched time the
// next heartbeats will report but an earlier, flushed activity already counted.

/** Seconds rounded to the millisecond, so sums of heartbeats carry no float noise. */
function roundSec(sec) {
  return Math.round(sec * 1000) / 1000;
}

function nonNegative(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function cleanText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The fields of a yt-heartbeat message the tracker uses, checked and normalized, or null
 * when `message` is not a heartbeat or names no valid video id.
 */
export function readHeartbeat(message) {
  if (message?.type !== YT_HEARTBEAT_MESSAGE || !isVideoId(message.videoId)) return null;
  return {
    videoId: message.videoId,
    title: cleanText(message.title),
    channel: cleanText(message.channel),
    channelUrl: cleanText(message.channelUrl),
    isShort: message.isShort === true,
    videoDurationSec: nonNegative(message.videoDurationSec),
    maxPositionSec: nonNegative(message.maxPositionSec),
    playing: message.playing === true,
    mode: message.mode === 'background_audio' ? 'background_audio' : 'foreground',
    watchedDeltaSec: nonNegative(message.watchedDeltaSec) ?? 0,
  };
}

/** The activity data (openActivity's shape) of the video a heartbeat describes. */
function videoActivityData(beat) {
  return {
    url: videoUrl(beat.videoId, beat.isShort),
    title: beat.title ?? '',
    source: 'youtube',
    mode: beat.mode,
    yt: {
      videoId: beat.videoId,
      channel: beat.channel,
      channelUrl: beat.channelUrl,
      isShort: beat.isShort,
      videoDurationSec: beat.videoDurationSec,
      watchedSec: 0,
      maxPositionSec: beat.maxPositionSec ?? 0,
    },
  };
}

/**
 * The watched time of `video` up to `end`: what the heartbeats reported, plus, when the
 * last one said "playing", the time since it arrived, which the next heartbeat would
 * have reported. So a flush or a close between two heartbeats loses nothing.
 */
export function watchedUpTo(video, end) {
  const unreportedSec = video.playing ? Math.max(0, end - video.reportedAt) / 1000 : 0;
  return roundSec(video.data.yt.watchedSec + unreportedSec);
}

/** `video` with its watched time brought up to `end` (see watchedUpTo). */
function withWatchedUpTo(video, end) {
  return { ...video, data: { ...video.data, yt: { ...video.data.yt, watchedSec: watchedUpTo(video, end) } } };
}

/**
 * `video` updated by the heartbeat `beat`, which arrived at `at`. Its watched time grows by
 * the heartbeat's `watchedDeltaSec`, less the part a flushed activity already counted, and
 * never by more than the real time since the previous heartbeat (plus a little slack).
 * Known metadata is kept when the heartbeat lacks it.
 */
export function absorbHeartbeat(video, beat, at) {
  const freshSec = Math.max(0, beat.watchedDeltaSec - video.creditSec);
  const elapsedSec = Math.max(0, at - video.reportedAt) / 1000;
  const countedSec = Math.min(freshSec, elapsedSec + DELTA_SLACK_SEC);
  const yt = video.data.yt;
  return {
    ...video,
    lastSeen: at,
    reportedAt: at,
    playing: beat.playing,
    creditSec: roundSec(Math.max(0, video.creditSec - beat.watchedDeltaSec)),
    data: {
      ...video.data,
      title: beat.title || video.data.title,
      yt: {
        ...yt,
        channel: beat.channel || yt.channel,
        channelUrl: beat.channelUrl || yt.channelUrl,
        videoDurationSec: beat.videoDurationSec ?? yt.videoDurationSec,
        maxPositionSec: Math.max(yt.maxPositionSec ?? 0, beat.maxPositionSec ?? 0),
        watchedSec: roundSec(yt.watchedSec + countedSec),
      },
    },
  };
}

/** The video id of the page at `url`, or null when it is not a video page. */
function pageVideoId(url) {
  return youtubePageInfo(url)?.videoId ?? null;
}

/**
 * The B1 idle rule with its video exception: 'idle' (no input for a minute) does not stop
 * a video that is playing, since whoever watches does not touch mouse or keyboard;
 * 'locked' always does.
 */
export function videoMayContinue(idleState, playing) {
  return idleState === 'active' || (idleState === 'idle' && playing);
}

/**
 * Null while the video activity is alive; otherwise `{ video, end }`, the activity to close
 * whatever Chrome says and when. Last seen more than 90 s ago, the PC slept or Chrome was
 * closed: it ends at `lastSeen` (spec, "Come nasce una sessione", point 4). Playing, but
 * with no heartbeat for as long, its content script is gone: it also ends at `lastSeen`,
 * which no checkpoint record goes past, but no watched time is credited after the last
 * heartbeat, since nothing shows the video went on.
 */
export function expiry(video, at) {
  if (at - video.lastSeen > WAKE_GAP_MS) return { video, end: video.lastSeen };
  if (video.playing && at - video.reportedAt > STALE_HEARTBEAT_MS) {
    return { video: { ...video, playing: false }, end: video.lastSeen };
  }
  return null;
}

/** `{ title, channel, channelUrl }` of video activity data, unknown values null. */
function metaOf(data) {
  return { title: data.title || null, channel: data.yt.channel, channelUrl: data.yt.channelUrl };
}

/** Video activity data with its unknown title, channel and channel URL taken from `extra`. */
function withMeta(data, extra) {
  const meta = fillMeta(metaOf(data), extra);
  return { ...data, title: meta.title ?? '', yt: { ...data.yt, channel: meta.channel, channelUrl: meta.channelUrl } };
}

/**
 * The activity that goes on after `video` is flushed at `at`: a new session of the same
 * video, whose heartbeats count from `at`. The watched time the flush credited ahead of
 * the next heartbeat is remembered in `creditSec`, so it is not counted twice.
 */
export function reopenVideo(video, at) {
  const creditedSec = watchedUpTo(video, at) - video.data.yt.watchedSec;
  return {
    ...openActivity({ ...video.data, yt: { ...video.data.yt, watchedSec: 0 } }, at),
    tabId: video.tabId,
    playing: video.playing,
    reportedAt: at,
    creditSec: roundSec(video.creditSec + creditedSec),
  };
}

/**
 * Builds the tracker. `chrome` is the extension API (or a fake of it). `store` writes to
 * the database: `putSessions(records)`, `getPaused()` (the value of `meta.paused`:
 * `{ until }`, `until` null meaning indefinitely), `clearPaused()`, and for videos
 * `getYtMeta(videoId)`, `putYtMeta(record)` (the ytMeta cache) and
 * `fillVideoMeta(videoId, meta)` (fills the missing title and channel of the stored
 * sessions of a video). `store.getSettings()`, when given, resolves to the privacy
 * settings of "Impostazioni" (shared/privacy.js), read again at every operation: the
 * minimum session length, `file://` and the blacklist; without it the tracker uses
 * `minSec` and the default settings. `store.getBackupDue(at)`, when given, resolves to
 * true when the backup reminder is due (backup.js); the badge then shows it unless
 * recording is paused. `now` is the clock. `lookupMeta(videoId)` resolves to
 * `{ title, channel, channelUrl }` or null: the oEmbed lookup (yt-meta.js).
 */
export function createTracker({
  chrome,
  store,
  now = Date.now,
  minSec: defaultMinSec = DEFAULT_MIN_SEC,
  lookupMeta = async () => null,
}) {
  // The settings of the running operation, read by loadSettings before each one.
  let privacy = { ...DEFAULT_PRIVACY_SETTINGS, minSessionSec: defaultMinSec };
  let minSec = defaultMinSec;

  /** Reads the settings again; a failed read keeps the previous ones. */
  async function loadSettings() {
    if (typeof store.getSettings !== 'function') return;
    try {
      privacy = normalizePrivacySettings(await store.getSettings());
      minSec = privacy.minSessionSec;
    } catch (error) {
      console.error('Diario Attività: impossibile leggere le impostazioni.', error);
    }
  }

  // Operations run one at a time, in the order their events arrived: each one reads the
  // stored activity, asks Chrome for its state and writes back. The chain itself holds no
  // state worth keeping; it only stops two events from interleaving. Each operation is
  // given the time its event arrived, not the time its turn came: on a busy PC the
  // storage writes of the operations before it can take seconds, and a tab switch or a
  // heartbeat happened when Chrome delivered it.
  let queue = Promise.resolve();

  function enqueue(operation) {
    const arrivedAt = now();
    const result = queue.then(async () => {
      await loadSettings();
      return operation(arrivedAt);
    });
    queue = result.catch((error) => {
      console.error('Diario Attività: errore del tracciamento delle schede.', error);
    });
    return result;
  }

  async function loadActivity() {
    const stored = await chrome.storage.session.get(ACTIVITY_KEY);
    if (ACTIVITY_KEY in stored) return stored[ACTIVITY_KEY];
    // The session area was emptied: the browser or the extension restarted.
    const kept = await chrome.storage.local.get(ACTIVITY_KEY);
    return kept[ACTIVITY_KEY] ?? null;
  }

  async function saveActivity(activity) {
    const value = { [ACTIVITY_KEY]: activity ?? null };
    await Promise.all([chrome.storage.session.set(value), chrome.storage.local.set(value)]);
  }

  /** The video activities, `{ [tabId]: video }`, kept like the tab activity. */
  async function loadVideos() {
    const stored = await chrome.storage.session.get(VIDEOS_KEY);
    if (VIDEOS_KEY in stored) return stored[VIDEOS_KEY] ?? {};
    const kept = await chrome.storage.local.get(VIDEOS_KEY);
    return kept[VIDEOS_KEY] ?? {};
  }

  async function saveVideos(videos) {
    const value = { [VIDEOS_KEY]: videos };
    await Promise.all([chrome.storage.session.set(value), chrome.storage.local.set(value)]);
  }

  /** 'active', 'idle' or 'locked': the override, else the state an event reported, else Chrome's. */
  async function idleStateNow(hints = {}) {
    const { [IDLE_OVERRIDE_KEY]: override } = await chrome.storage.session.get(IDLE_OVERRIDE_KEY);
    return override ?? hints.idleState ?? (await chrome.idle.queryState(IDLE_DETECTION_SEC));
  }

  /**
   * The id of the focused Chrome window, or null when Chrome is not in the foreground.
   * `hint` is the window id a windows.onFocusChanged event just reported.
   */
  async function focusedWindowId(hint) {
    if (hint !== undefined) return hint === chrome.windows.WINDOW_ID_NONE ? null : hint;
    try {
      const window = await chrome.windows.getLastFocused();
      return window?.focused ? window.id : null;
    } catch {
      return null; // no window at all
    }
  }

  /**
   * What the current activity should be right now: `{ tabId, data }` or null. The
   * active tab of the focused window; with Chrome in the background, an audible tab that
   * is not YouTube (B2 records YouTube's background audio); nothing while the user is
   * idle or the screen is locked. `hints` carries the state an event just reported
   * (`idleState`, `windowId`), which is used instead of asking Chrome again. An idle
   * override (setIdleOverride) wins over both.
   */
  async function wantedActivity(previous, hints) {
    if ((await idleStateNow(hints)) !== 'active') return null;
    const windowId = await focusedWindowId(hints.windowId);
    if (windowId !== null) {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      const data = tab ? tabActivityData(tab, 'foreground', privacy) : null;
      return data ? { tabId: tab.id, data } : null;
    }
    const audible = (await chrome.tabs.query({ audible: true })).filter(
      (tab) => !tab.mutedInfo?.muted && youtubePageInfo(tab.url) === null && tabActivityData(tab, 'background_audio', privacy),
    );
    // Several tabs playing at once: stay with the one already recorded.
    const tab = audible.find((candidate) => candidate.id === previous?.tabId) ?? audible[0];
    return tab ? { tabId: tab.id, data: tabActivityData(tab, 'background_audio', privacy) } : null;
  }

  /** `meta.paused` when the pause is still running; an expired pause is cleared. */
  async function currentPause(at) {
    const paused = await store.getPaused();
    if (!paused) return null;
    if (paused.until != null && paused.until <= at) {
      await store.clearPaused();
      return null;
    }
    return paused;
  }

  /** Whether the backup reminder is due; a failed read never stops the recording. */
  async function backupDue(at) {
    if (typeof store.getBackupDue !== 'function') return false;
    try {
      return Boolean(await store.getBackupDue(at));
    } catch (error) {
      console.error('Diario Attività: impossibile controllare la data dell\'ultimo backup.', error);
      return false;
    }
  }

  /** Shows the badge for the pause or the backup reminder, the pause first. */
  async function showBadge(paused, at) {
    const text = badgeText({ paused, backupDue: !paused && (await backupDue(at)) });
    const stored = await chrome.storage.session.get(BADGE_KEY);
    if ((stored[BADGE_KEY] ?? '') === text) return;
    await chrome.action.setBadgeText({ text });
    await chrome.storage.session.set({ [BADGE_KEY]: text });
  }

  /**
   * Brings the stored activity in line with Chrome at `at`. A stale activity (the PC
   * slept, Chrome was closed) is closed at its `lastSeen`; one that no longer matches
   * what the user is doing is closed at `at` and the new one opened. With
   * `saveCheckpoint`, the activity's record so far is written too. Returns the activity
   * and the records to write.
   */
  async function reconcile(at, { saveCheckpoint = false, ...hints } = {}) {
    const records = [];
    const woken = resumeAfterWake(await loadActivity(), at, { minSec });
    records.push(...woken.sessions);
    let activity = woken.activity;

    const paused = await currentPause(at);
    await showBadge(Boolean(paused), at);
    const wanted = paused ? null : await wantedActivity(activity, hints);

    if (activity && !(wanted && sameActivity(activity, wanted.data))) {
      records.push(...closeActivity(activity, at, { minSec }));
      activity = null;
    }
    if (wanted && !activity) {
      activity = { ...openActivity(wanted.data, at), tabId: wanted.tabId };
    } else if (wanted) {
      // Same activity: follow its tab and keep the latest title (it arrives after the URL).
      activity = {
        ...activity,
        tabId: wanted.tabId,
        lastSeen: at,
        data: { ...activity.data, title: wanted.data.title },
      };
    }
    if (saveCheckpoint && activity) {
      const saved = checkpoint(activity, at, { minSec });
      activity = saved.activity;
      if (saved.session) records.push(saved.session);
    }
    return { activity, records };
  }

  async function commit({ activity, records }) {
    if (records.length > 0) await store.putSessions(records);
    await saveActivity(activity);
    return records;
  }

  // --- Video activities ---------------------------------------------------------------

  /** The records of `video` closed at `end`, its watched time brought up to `end`. */
  function closeVideo(video, end, at) {
    return closeActivity(withWatchedUpTo(video, end), end, { minSec, updatedAt: at });
  }

  // Videos whose metadata was already asked of oEmbed. In memory only: a restarted worker
  // may ask once more for the same video, which costs one request and loses nothing.
  const askedMeta = new Set();
  const pendingMeta = new Set();

  /** Starts an oEmbed lookup for `videoId`, once; its answer is stored when it arrives. */
  function requestMeta(videoId) {
    if (askedMeta.has(videoId)) return;
    askedMeta.add(videoId);
    const done = Promise.resolve()
      .then(() => lookupMeta(videoId))
      .then((meta) => (meta ? enqueue(() => storeMeta(videoId, meta)) : undefined))
      .catch((error) => {
        console.error('Diario Attività: impossibile salvare titolo e canale del video.', error);
      })
      .finally(() => pendingMeta.delete(done));
    pendingMeta.add(done);
  }

  /** Caches `meta` in ytMeta and fills the gaps of the video's open activities and stored sessions. */
  async function storeMeta(videoId, meta) {
    await store.putYtMeta({ videoId, ...meta, fetchedAt: now() });
    const videos = await loadVideos();
    let changed = false;
    for (const [tabId, video] of Object.entries(videos)) {
      if (video.data.yt.videoId !== videoId) continue;
      videos[tabId] = { ...video, data: withMeta(video.data, meta) };
      changed = true;
    }
    if (changed) await saveVideos(videos);
    await store.fillVideoMeta(videoId, meta);
  }

  /**
   * A new video activity for the heartbeat `beat` of tab `tabId`. A title or channel the
   * page did not give comes from the ytMeta cache, else from an oEmbed lookup started now
   * (spec B2), but not when YouTube is on the "solo dominio" list: the lookup would store
   * the title and channel in ytMeta, which the write filter does not see. The heartbeat's
   * watched time is not counted: it lies before the start.
   */
  async function openVideo(beat, tabId, at) {
    let data = videoActivityData(beat);
    if (isMetaMissing(metaOf(data))) {
      data = withMeta(data, await store.getYtMeta(beat.videoId));
      if (isMetaMissing(metaOf(data)) && privacyRule(data.url, privacy) === null) requestMeta(beat.videoId);
    }
    return { ...openActivity(data, at), tabId, playing: beat.playing, reportedAt: at, creditSec: 0 };
  }

  /**
   * Turns a yt-heartbeat from the content script into the video activity of its tab (spec
   * B2, "Nel service worker"). The same key `yt:<videoId>:<mode>` extends the activity;
   * a different one closes it and opens the new one. Nothing is opened for a paused video
   * in the background, while recording is paused, while the screen is locked, while the
   * user is idle and the video is not playing (B1, video exception), while YouTube is
   * blacklisted (B7), or for a heartbeat whose video is no longer the tab's page (the last
   * one of a video left behind). Resolves to the records written.
   */
  function heartbeat(message, sender) {
    const beat = readHeartbeat(message);
    const tabId = sender?.tab?.id;
    if (!beat || !Number.isInteger(tabId)) return Promise.resolve([]);
    const pageUrl = sender.tab.url ?? sender.url;
    return enqueue(async (at) => {
      const videos = await loadVideos();
      const records = [];
      for (const [id, video] of Object.entries(videos)) {
        const expired = expiry(video, at);
        if (!expired) continue;
        records.push(...closeVideo(expired.video, expired.end, at));
        delete videos[id];
      }

      const onPage = pageVideoId(pageUrl) === beat.videoId;
      let video = videos[tabId] ?? null;
      const sameVideo = video?.data.yt.videoId === beat.videoId;
      if (onPage || sameVideo) {
        const wanted =
          onPage &&
          privacyRule(pageUrl, privacy) !== 'blacklist' &&
          (beat.playing || beat.mode === 'foreground') &&
          !(await currentPause(at)) &&
          videoMayContinue(await idleStateNow(), beat.playing);
        const key = activityKey({ yt: { videoId: beat.videoId }, mode: beat.mode });
        // A mode change: the time it reports was watched in the old mode.
        if (sameVideo) video = absorbHeartbeat(video, beat, at);
        if (video && !(wanted && video.key === key)) {
          records.push(...closeVideo(video, at, at));
          video = null;
        }
        if (!video && wanted) video = await openVideo(beat, tabId, at);
        if (video) videos[tabId] = video;
        else delete videos[tabId];
      }

      if (records.length > 0) await store.putSessions(records);
      await saveVideos(videos);
      return records;
    });
  }

  /**
   * Brings the video activities in line with Chrome at `at` and returns the records to
   * write. A video activity goes on while its tab still shows that video and it plays, or,
   * paused, while its tab is the one in front: a paused video in the foreground stays the
   * same session. It is closed when recording is paused, when the screen locks, when the
   * user is idle and the video is not playing (B1, video exception), after a sleep (at
   * `lastSeen`) and when its heartbeats stopped (at the last one). With `saveCheckpoint`,
   * the record so far of each is written too.
   */
  async function reconcileVideos(at, { saveCheckpoint = false, ...hints } = {}) {
    const videos = await loadVideos();
    const entries = Object.entries(videos);
    if (entries.length === 0) return [];
    const records = [];
    const paused = Boolean(await currentPause(at));
    const idleState = await idleStateNow(hints);
    const windowId = await focusedWindowId(hints.windowId);
    const tabs = new Map((await chrome.tabs.query({})).map((tab) => [tab.id, tab]));
    const kept = {};
    for (const [tabId, video] of entries) {
      const expired = expiry(video, at);
      if (expired) {
        records.push(...closeVideo(expired.video, expired.end, at));
        continue;
      }
      const tab = tabs.get(video.tabId);
      const onPage = Boolean(tab) && pageVideoId(tab.url) === video.data.yt.videoId;
      const inFront = Boolean(tab?.active) && windowId !== null && tab.windowId === windowId;
      const stays =
        !paused &&
        onPage &&
        videoMayContinue(idleState, video.playing) &&
        (video.playing || (video.data.mode === 'foreground' && inFront));
      if (!stays) {
        records.push(...closeVideo(video, at, at));
        continue;
      }
      const next = { ...video, lastSeen: at };
      if (saveCheckpoint) {
        const saved = checkpoint(withWatchedUpTo(next, at), at, { minSec });
        if (saved.session) records.push(saved.session);
      }
      kept[tabId] = next;
    }
    await saveVideos(kept);
    return records;
  }

  /** Closes every video activity at `at` and opens it again (flush). Returns the records. */
  async function reopenVideos(at) {
    const videos = await loadVideos();
    const records = [];
    const reopened = {};
    for (const [tabId, video] of Object.entries(videos)) {
      records.push(...closeVideo(video, at, at));
      reopened[tabId] = reopenVideo(video, at);
    }
    await saveVideos(reopened);
    return records;
  }

  // --- Entry points -------------------------------------------------------------------

  /** The tab activity and the video activities brought in line with Chrome at `at`. */
  async function reconcileAll(at, options = {}) {
    const { activity, records } = await reconcile(at, options);
    records.push(...(await reconcileVideos(at, options)));
    return { activity, records };
  }

  /**
   * Re-reads Chrome's state and updates the current activity and the video activities.
   * `options`: `saveCheckpoint` (the alarm), and the hints `idleState` and `windowId` (see
   * wantedActivity). Resolves to the records written.
   */
  function sync(options = {}) {
    return enqueue(async (at) => commit(await reconcileAll(at, options)));
  }

  /** Updates the video activities only: a tab that is not in front changed its page. */
  function syncVideos() {
    return enqueue(async (at) => {
      const records = await reconcileVideos(at);
      if (records.length > 0) await store.putSessions(records);
      return records;
    });
  }

  /**
   * Closes and writes the current activity and every video activity, then opens them
   * again for the same tabs (diarioDebug.flush). Resolves to the records written.
   */
  function flush() {
    return enqueue(async (at) => {
      const { activity, records } = await reconcileAll(at);
      records.push(...(await reopenVideos(at)));
      if (!activity) return commit({ activity, records });
      records.push(...closeActivity(activity, at, { minSec }));
      const reopened = { ...openActivity(activity.data, at), tabId: activity.tabId };
      return commit({ activity: reopened, records });
    });
  }

  /**
   * Fixes the idle state the tracker uses ('active', 'idle' or 'locked'), whatever Chrome
   * reports; null gives it back to Chrome (diarioDebug.setIdleOverride). Chrome reads it
   * from the operating system, so on a PC nobody has touched for a minute every test
   * would see 'idle'; the end-to-end tests set 'active' to give the same answer on any
   * machine (PLAN.md invariant 6). Kept in the session area, so it survives a restart of
   * the worker. Resolves to the records written by the update it triggers.
   */
  function setIdleOverride(state) {
    if (state !== null && !IDLE_STATES.includes(state)) {
      return Promise.reject(new TypeError(`unknown idle state: ${state}`));
    }
    return enqueue(async (at) => {
      await chrome.storage.session.set({ [IDLE_OVERRIDE_KEY]: state });
      return commit(await reconcileAll(at));
    });
  }

  /** Resolves once every oEmbed lookup started so far is answered and stored (tests). */
  async function settled() {
    while (pendingMeta.size > 0) await Promise.all([...pendingMeta]);
    await queue;
  }

  /** Starts the alarm and idle detection. Chrome may drop alarms on restart, hence the check. */
  async function start() {
    chrome.idle.setDetectionInterval(IDLE_DETECTION_SEC);
    if (!(await chrome.alarms.get(CHECKPOINT_ALARM))) {
      await chrome.alarms.create(CHECKPOINT_ALARM, { periodInMinutes: CHECKPOINT_PERIOD_MIN });
    }
  }

  /**
   * Adds every listener. Call it synchronously while the service worker script first
   * runs: Chrome only wakes a stopped worker for listeners added then.
   */
  function register() {
    chrome.tabs.onActivated.addListener(() => sync());
    chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
      // The active tab's page or title changed, or a tab started or stopped playing
      // sound (it matters while Chrome is in the background).
      const pageChanged = tab?.active && ('url' in change || 'title' in change);
      if (pageChanged || 'audible' in change || 'mutedInfo' in change) return sync();
      // A tab behind may have left the video it was playing.
      if ('url' in change) return syncVideos();
      return undefined;
    });
    chrome.tabs.onRemoved.addListener(() => sync());
    chrome.windows.onFocusChanged.addListener((windowId) => sync({ windowId }));
    chrome.idle.onStateChanged.addListener((idleState) => sync({ idleState }));
    chrome.runtime.onStartup.addListener(() => sync());
    chrome.runtime.onInstalled.addListener(() => sync());
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === CHECKPOINT_ALARM) return sync({ saveCheckpoint: true });
      return undefined;
    });
    chrome.runtime.onMessage.addListener((message, sender) => {
      // No answer is sent: the content script does not wait for one.
      if (message?.type === YT_HEARTBEAT_MESSAGE) heartbeat(message, sender);
      return undefined;
    });
    return start();
  }

  return { register, sync, flush, setIdleOverride, heartbeat, settled };
}
