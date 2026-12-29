// Hands the sessions to the owner's local archive (PLAN.md task M10.1): a program on this PC,
// reached through native messaging, that keeps everything seen and read. Nothing goes over
// the network: Chrome starts the program and talks to it through its standard input and
// output. Every 60 minutes, and once when Chrome starts, a run sends the sessions of the last
// 14 days in pages of 500, each only after the archive acknowledged the one before; the
// first run, and one every 7 days, sends every session, because categories and corrections
// change old rows. The archive replaces a row it already has by its id, so a row sent twice
// is harmless. A run never deletes or changes a session; when the archive is missing, goes
// away or stays silent, the run stores the error in `meta.hubPush` and waits for the next
// alarm. The plan and the text are pure; the adapter touches chrome.* only through the
// `chrome` it is given.

import { localDay } from '../shared/utils.js';

/** The `meta` key of the state: `{ lastOkAt, lastFullAt, error }`. */
export const HUB_PUSH_META_KEY = 'hubPush';

/** Name of the alarm that starts a run every hour. */
export const HUB_PUSH_ALARM = 'hub-push';

export const HUB_PUSH_PERIOD_MIN = 60;

/** The native messaging host of the archive. */
export const HUB_HOST = 'com.robertoreale.lifelog';

/** Sessions in one message; the host refuses more than 5,000. */
export const HUB_PAGE_SIZE = 500;

/** A run that is not a full one sends the sessions of this many days, today included. */
export const HUB_RECENT_DAYS = 14;

/** How often a run sends every session. */
export const HUB_FULL_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

/** How long the host may take to answer one message before the run ends. */
export const HUB_ANSWER_TIMEOUT_MS = 30 * 1000;

/** The stored state, with anything missing or malformed as null. */
export function normalizeHubPushState(value) {
  const time = (ms) => (Number.isFinite(ms) ? ms : null);
  return {
    lastOkAt: time(value?.lastOkAt),
    lastFullAt: time(value?.lastFullAt),
    error: typeof value?.error === 'string' ? value.error : null,
  };
}

/**
 * What a run at `now` sends, given the stored `state`: `{ full: true, fromDay: null }` when no
 * full run has completed yet or the last one completed 7 days or more ago, otherwise
 * `{ full: false, fromDay }`, the first of the last 14 days (`YYYY-MM-DD`, local time).
 */
export function hubPushPlan(state, now) {
  const { lastFullAt } = normalizeHubPushState(state);
  if (lastFullAt === null || now - lastFullAt >= HUB_FULL_EVERY_MS) return { full: true, fromDay: null };
  const today = new Date(now);
  const first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (HUB_RECENT_DAYS - 1), 12);
  return { full: false, fromDay: localDay(first.getTime()) };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** The line of "Impostazioni": when the archive last received the sessions, or that it never did. */
export function hubPushText(state) {
  const { lastOkAt } = normalizeHubPushState(state);
  if (lastOkAt === null) return 'Archivio personale: non collegato';
  const d = new Date(lastOkAt);
  return `Archivio personale: ultimo invio ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()} alle ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const defaultTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle),
};

/**
 * Opens the port to the host. `request(message)` sends one message and resolves to the
 * host's answer; it rejects when the port closes, when the host answers `error`, or when no
 * answer comes within `timeoutMs`. Once it has failed, the connection stays failed.
 */
function connectHub(chrome, timers, timeoutMs) {
  const port = chrome.runtime.connectNative(HUB_HOST);
  let pending = null;
  let failure = null;

  function fail(error) {
    failure ??= error;
    if (!pending) return;
    const { reject, timer } = pending;
    pending = null;
    timers.clear(timer);
    reject(failure);
  }

  port.onMessage.addListener((message) => {
    if (message?.type === 'error') {
      fail(new Error(`the archive refused the message: ${message.error ?? 'no reason given'}`));
      return;
    }
    if (!pending) return;
    const { resolve, timer } = pending;
    pending = null;
    timers.clear(timer);
    resolve(message);
  });
  port.onDisconnect.addListener(() => {
    // Reading lastError here also keeps Chrome from logging it as unchecked.
    const reason = chrome.runtime.lastError?.message;
    fail(new Error(reason ? `the archive is not reachable: ${reason}` : 'the archive closed the connection'));
  });

  function request(message) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const timer = timers.set(() => {
        fail(new Error(`the archive did not answer within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      pending = { resolve, reject, timer };
      try {
        port.postMessage(message);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function close() {
    try {
      port.disconnect();
    } catch {
      // Already closed.
    }
  }

  return { request, close };
}

/**
 * The adapter. `store` gives `getState()` and `setState(state)` (`meta.hubPush`),
 * `sessionsFromDay(day)`, the sessions whose `day` is `day` or later (read through the `day`
 * index), and `sessionsAfter(id, limit)`, at most `limit` sessions in primary-key order
 * whose id comes after `id` (from the first when `id` is null). `now` is the clock;
 * `timers` (`set`, `clear`) and `timeoutMs` let tests drive the wait for an answer.
 */
export function createHubPush({
  chrome,
  store,
  now = () => Date.now(),
  timers = defaultTimers,
  timeoutMs = HUB_ANSWER_TIMEOUT_MS,
}) {
  let running = null;

  /** The pages of a run, read one at a time, so a full run never holds every session. */
  async function* pages(plan) {
    if (!plan.full) {
      const rows = await store.sessionsFromDay(plan.fromDay);
      for (let i = 0; i < rows.length; i += HUB_PAGE_SIZE) yield rows.slice(i, i + HUB_PAGE_SIZE);
      return;
    }
    let after = null;
    for (;;) {
      const rows = await store.sessionsAfter(after, HUB_PAGE_SIZE);
      if (rows.length > 0) yield rows;
      if (rows.length < HUB_PAGE_SIZE) return;
      after = rows[rows.length - 1].id;
    }
  }

  async function push() {
    const state = normalizeHubPushState(await store.getState());
    const startedAt = now();
    const plan = hubPushPlan(state, startedAt);
    let hub = null;
    let sentPages = 0;
    let sentRows = 0;
    let next;
    try {
      hub = connectHub(chrome, timers, timeoutMs);
      for await (const rows of pages(plan)) {
        const id = sentPages;
        const answer = await hub.request({ type: 'rows', id, rows });
        if (answer?.type !== 'ack' || answer.id !== id) {
          throw new Error(`the archive answered page ${id} with ${JSON.stringify(answer)}`);
        }
        sentPages += 1;
        sentRows += rows.length;
      }
      if (sentPages === 0) {
        // Nothing to send: a ping still tells whether the archive is there.
        const answer = await hub.request({ type: 'ping' });
        if (answer?.type !== 'pong') throw new Error(`the archive answered the ping with ${JSON.stringify(answer)}`);
      }
      // A full run counts from its start: a row changed while it ran goes in the next one.
      next = { lastOkAt: now(), lastFullAt: plan.full ? startedAt : state.lastFullAt, error: null };
    } catch (error) {
      next = { ...state, error: String(error?.message ?? error) };
    } finally {
      hub?.close();
    }
    await store.setState(next);
    return { full: plan.full, pages: sentPages, rows: sentRows, state: next };
  }

  /**
   * One run, never two at once: a run asked for while one is going gets that one. Resolves
   * to `{ full, pages, rows, state }`, `state` being what it stored; it never rejects (a
   * failure to read or store the state resolves to `{ error }`).
   */
  function run() {
    running ??= push()
      .catch((error) => {
        console.error('Diario Attività: impossibile inviare le sessioni all\'archivio personale.', error);
        return { error: String(error?.message ?? error) };
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  /** Creates the hourly alarm unless it exists: Chrome may drop alarms on restart. */
  async function start() {
    if (!(await chrome.alarms.get(HUB_PUSH_ALARM))) {
      await chrome.alarms.create(HUB_PUSH_ALARM, { periodInMinutes: HUB_PUSH_PERIOD_MIN });
    }
  }

  /**
   * Adds the alarm and start-up listeners. Call it synchronously while the service worker
   * script first runs: Chrome only wakes a stopped worker for listeners added then.
   */
  function register() {
    chrome.alarms.onAlarm.addListener((alarm) => (alarm.name === HUB_PUSH_ALARM ? run() : undefined));
    chrome.runtime.onStartup.addListener(() => run());
    return start();
  }

  return { register, run };
}
