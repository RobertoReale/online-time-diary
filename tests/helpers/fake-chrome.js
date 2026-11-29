// A small in-memory stand-in for the parts of the chrome.* API the tab tracker uses, so
// node --test can drive background/tracker.js. Tests change `state` (tabs, focus, idle
// state) and then fire the matching event with `dispatch`, as Chrome would.

/** An event object: `addListener`, plus `dispatch(...args)`, which awaits every listener. */
function fakeEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
    async dispatch(...args) {
      await Promise.all(listeners.map((listener) => listener(...args)));
    },
  };
}

/** A chrome.storage area kept in `data`; values go through structuredClone, as in Chrome. */
function fakeStorageArea(data) {
  return {
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data[key] = structuredClone(value);
    },
    /** Test helper: forget everything, as Chrome does with the session area on restart. */
    clearAll() {
      for (const key of Object.keys(data)) delete data[key];
    },
  };
}

export const WINDOW_ID_NONE = -1;

/**
 * `{ chrome, state }`. `state.windows` is a list of `{ id, focused }`, `state.tabs` a list
 * of `{ id, windowId, active, url, title, audible, mutedInfo }`, `state.idleState` the
 * answer of idle.queryState, `state.badge` the badge text, `state.alarms` a Map by name,
 * `state.session` and `state.local` the two storage areas' contents.
 */
export function createFakeChrome() {
  const state = {
    windows: [{ id: 1, focused: true }],
    tabs: [],
    idleState: 'active',
    detectionIntervalSec: null,
    badge: '',
    alarms: new Map(),
    session: {},
    local: {},
  };

  function matches(tab, query) {
    if (query.active !== undefined && tab.active !== query.active) return false;
    if (query.windowId !== undefined && tab.windowId !== query.windowId) return false;
    if (query.audible !== undefined && Boolean(tab.audible) !== query.audible) return false;
    return true;
  }

  const chrome = {
    storage: { session: fakeStorageArea(state.session), local: fakeStorageArea(state.local) },
    tabs: {
      async query(query) {
        return state.tabs.filter((tab) => matches(tab, query)).map((tab) => ({ ...tab }));
      },
      onActivated: fakeEvent(),
      onUpdated: fakeEvent(),
      onRemoved: fakeEvent(),
    },
    windows: {
      WINDOW_ID_NONE,
      async getLastFocused() {
        const window = state.windows.find((w) => w.focused) ?? state.windows[0];
        if (!window) throw new Error('No last-focused window');
        return { ...window };
      },
      onFocusChanged: fakeEvent(),
    },
    idle: {
      async queryState() {
        return state.idleState;
      },
      setDetectionInterval(seconds) {
        state.detectionIntervalSec = seconds;
      },
      onStateChanged: fakeEvent(),
    },
    action: {
      async setBadgeText({ text }) {
        state.badge = text;
      },
    },
    alarms: {
      async get(name) {
        return state.alarms.get(name);
      },
      async create(name, info) {
        state.alarms.set(name, { name, ...info });
      },
      onAlarm: fakeEvent(),
    },
    runtime: {
      onStartup: fakeEvent(),
      onInstalled: fakeEvent(),
      onMessage: fakeEvent(),
    },
  };

  return { chrome, state };
}
