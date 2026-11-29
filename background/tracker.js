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

import {
  DEFAULT_MIN_SEC,
  openActivity,
  activityKey,
  checkpoint,
  closeActivity,
  resumeAfterWake,
} from './sessions.js';
import { isIgnoredUrl, youtubePageInfo, youtubeTitle } from '../shared/utils.js';

/** Name of the periodic save alarm (spec, "Come nasce una sessione", point 3). */
export const CHECKPOINT_ALARM = 'checkpoint';

/** The alarm period: 30 s, the shortest chrome.alarms allows. */
export const CHECKPOINT_PERIOD_MIN = 0.5;

/** Seconds without input after which Chrome reports the user as idle (spec B1). */
export const IDLE_DETECTION_SEC = 60;

/** Badge shown on the extension icon while recording is paused (spec B1, "Pausa"). */
export const PAUSE_BADGE = 'II';

// chrome.storage keys. The session area holds the current activity, as the spec asks;
// Chrome empties it when the browser closes or the extension is reloaded or updated, so
// the activity is also copied to the local area, which lets runtime.onStartup and
// onInstalled close an activity that was open when Chrome closed (README, "Differences
// from the spec").
const ACTIVITY_KEY = 'currentActivity';
const PAUSE_BADGE_KEY = 'pauseBadgeShown';
const IDLE_OVERRIDE_KEY = 'idleOverride';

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
 * ignorare") and YouTube videos (invariant 11). Other YouTube pages get their readable
 * title ("YouTube · home", "YouTube · ricerca: <testo>").
 */
export function tabActivityData(tab, mode = 'foreground') {
  const url = tab?.url;
  if (isIgnoredUrl(url) || isYouTubeVideoPage(url)) return null;
  const title = youtubeTitle(youtubePageInfo(url)) ?? tab.title ?? '';
  return { url, title, mode };
}

/** True when an activity with `data` continues `activity` instead of replacing it. */
function sameActivity(activity, data) {
  return activity.key === activityKey(data) && activity.data.mode === data.mode;
}

/**
 * Builds the tracker. `chrome` is the extension API (or a fake of it). `store` writes to
 * the database: `putSessions(records)`, `getPaused()` (the value of `meta.paused`:
 * `{ until }`, `until` null meaning indefinitely) and `clearPaused()`. `now` is the clock.
 */
export function createTracker({ chrome, store, now = Date.now, minSec = DEFAULT_MIN_SEC }) {
  // Operations run one at a time, in the order their events arrived: each one reads the
  // stored activity, asks Chrome for its state and writes back. The chain itself holds no
  // state worth keeping; it only stops two events from interleaving.
  let queue = Promise.resolve();

  function enqueue(operation) {
    const result = queue.then(operation);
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
    const { [IDLE_OVERRIDE_KEY]: override } = await chrome.storage.session.get(IDLE_OVERRIDE_KEY);
    const idleState =
      override ?? hints.idleState ?? (await chrome.idle.queryState(IDLE_DETECTION_SEC));
    if (idleState !== 'active') return null;
    const windowId = await focusedWindowId(hints.windowId);
    if (windowId !== null) {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      const data = tab ? tabActivityData(tab) : null;
      return data ? { tabId: tab.id, data } : null;
    }
    const audible = (await chrome.tabs.query({ audible: true })).filter(
      (tab) => !tab.mutedInfo?.muted && youtubePageInfo(tab.url) === null && tabActivityData(tab),
    );
    // Several tabs playing at once: stay with the one already recorded.
    const tab = audible.find((candidate) => candidate.id === previous?.tabId) ?? audible[0];
    return tab ? { tabId: tab.id, data: tabActivityData(tab, 'background_audio') } : null;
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

  async function showPauseBadge(paused) {
    const stored = await chrome.storage.session.get(PAUSE_BADGE_KEY);
    if (Boolean(stored[PAUSE_BADGE_KEY]) === paused) return;
    await chrome.action.setBadgeText({ text: paused ? PAUSE_BADGE : '' });
    await chrome.storage.session.set({ [PAUSE_BADGE_KEY]: paused });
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
    await showPauseBadge(Boolean(paused));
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

  /**
   * Re-reads Chrome's state and updates the current activity. `options`: `saveCheckpoint`
   * (the alarm), and the hints `idleState` and `windowId` (see wantedActivity). Resolves
   * to the records written.
   */
  function sync(options = {}) {
    return enqueue(async () => commit(await reconcile(now(), options)));
  }

  /**
   * Closes and writes the current activity, then opens a new one for the same tab
   * (diarioDebug.flush). Resolves to the records written.
   */
  function flush() {
    return enqueue(async () => {
      const at = now();
      const { activity, records } = await reconcile(at);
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
    return enqueue(async () => {
      await chrome.storage.session.set({ [IDLE_OVERRIDE_KEY]: state });
      return commit(await reconcile(now()));
    });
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
    return start();
  }

  return { register, sync, flush, setIdleOverride };
}
