import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  HUB_FULL_EVERY_MS,
  HUB_HOST,
  HUB_PAGE_SIZE,
  HUB_PUSH_ALARM,
  HUB_PUSH_PERIOD_MIN,
  createHubPush,
  hubPushPlan,
  hubPushText,
  normalizeHubPushState,
} from '../background/hub-push.js';
import { createFakeChrome } from './helpers/fake-chrome.js';

const at = (...parts) => new Date(...parts).getTime();
const NOW = at(2026, 11, 29, 12, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Lets every pending promise callback and macrotask run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function listeners() {
  const list = [];
  return { addListener: (fn) => list.push(fn), fire: (...args) => list.forEach((fn) => fn(...args)) };
}

/**
 * A fake native messaging host behind chrome.runtime.connectNative. `answer(message, host)`
 * decides what the host does with each message the extension posts: it returns the reply to
 * send (asynchronously), or undefined to stay silent; `host.disconnect(reason)` closes the
 * port as Chrome does, `reason` becoming chrome.runtime.lastError. `missing: true` makes the
 * host absent: the port disconnects at once with Chrome's message.
 */
function installHost(chrome, { answer = ackEverything, missing = false } = {}) {
  const host = { connects: [], posted: [], disconnected: false, port: null };
  chrome.runtime.lastError = undefined;
  chrome.runtime.connectNative = (name) => {
    host.connects.push(name);
    const onMessage = listeners();
    const onDisconnect = listeners();
    let open = true;
    host.disconnect = (reason) => {
      if (!open) return;
      open = false;
      chrome.runtime.lastError = reason ? { message: reason } : undefined;
      onDisconnect.fire();
      chrome.runtime.lastError = undefined;
    };
    host.reply = (message) => {
      if (open) onMessage.fire(structuredClone(message));
    };
    const port = {
      name,
      onMessage,
      onDisconnect,
      postMessage(message) {
        if (!open) throw new Error('Attempting to use a disconnected port object');
        host.posted.push(structuredClone(message));
        const reply = answer(message, host);
        if (reply !== undefined) setImmediate(() => host.reply(reply));
      },
      disconnect() {
        open = false;
        host.disconnected = true;
      },
    };
    host.port = port;
    if (missing) setImmediate(() => host.disconnect('Specified native messaging host not found.'));
    return port;
  };
  return host;
}

function ackEverything(message) {
  if (message.type === 'ping') return { type: 'pong' };
  return { type: 'ack', id: message.id };
}

/** Sessions of `count` rows, spread over the days before `NOW`, ids sortable. */
function makeSessions(count, { daysBack = 60 } = {}) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const start = NOW - (i % daysBack) * DAY_MS - 3600 * 1000;
    const d = new Date(start);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    rows.push({ id: `s-${String(i).padStart(5, '0')}`, start, end: start + 60_000, day, device: 'pc', domain: 'example.com' });
  }
  return rows;
}

/** A store kept in memory, recording the reads it was asked for. */
function memoryStore(sessions, state) {
  const store = {
    state,
    sessions,
    reads: [],
    async getState() {
      return store.state;
    },
    async setState(value) {
      store.state = structuredClone(value);
    },
    async sessionsFromDay(day) {
      store.reads.push({ fromDay: day });
      return store.sessions.filter((s) => s.day >= day).map((s) => structuredClone(s));
    },
    async sessionsAfter(id, limit) {
      store.reads.push({ after: id, limit });
      return [...store.sessions]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .filter((s) => id === null || s.id > id)
        .slice(0, limit)
        .map((s) => structuredClone(s));
    },
  };
  return store;
}

function rowsOf(posted) {
  return posted.filter((m) => m.type === 'rows');
}

test('hubPushPlan: a full run first and every 7 days, otherwise the last 14 days', () => {
  assert.deepEqual(hubPushPlan(undefined, NOW), { full: true, fromDay: null });
  assert.deepEqual(hubPushPlan({ lastOkAt: NOW - 1000, error: null }, NOW), { full: true, fromDay: null });
  assert.deepEqual(hubPushPlan({ lastFullAt: NOW - HUB_FULL_EVERY_MS }, NOW), { full: true, fromDay: null });
  assert.deepEqual(hubPushPlan({ lastFullAt: NOW - HUB_FULL_EVERY_MS + 1 }, NOW), { full: false, fromDay: '2026-12-16' });
  assert.deepEqual(hubPushPlan({ lastFullAt: at(2026, 11, 28) }, at(2027, 0, 3, 0, 5)), { full: false, fromDay: '2026-12-21' });
});

test('normalizeHubPushState and hubPushText: "non collegato" until a run succeeds', () => {
  assert.deepEqual(normalizeHubPushState(undefined), { lastOkAt: null, lastFullAt: null, error: null });
  assert.equal(hubPushText(undefined), 'Archivio personale: non collegato');
  assert.equal(hubPushText({ lastOkAt: null, error: 'the archive is not reachable' }), 'Archivio personale: non collegato');
  assert.equal(hubPushText({ lastOkAt: at(2026, 11, 29, 9, 5) }), 'Archivio personale: ultimo invio 29/12/2026 alle 09:05');
});

test('a first run sends every session in pages of 500 and stores lastOkAt and lastFullAt', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome);
  const sessions = makeSessions(1203, { daysBack: 400 });
  const store = memoryStore(sessions, undefined);
  let clock = NOW;
  const hub = createHubPush({ chrome, store, now: () => clock++ });

  const result = await hub.run();

  assert.deepEqual(host.connects, [HUB_HOST]);
  const pages = rowsOf(host.posted);
  assert.deepEqual(pages.map((m) => m.id), [0, 1, 2]);
  assert.deepEqual(pages.map((m) => m.rows.length), [HUB_PAGE_SIZE, HUB_PAGE_SIZE, 203]);
  const sent = pages.flatMap((m) => m.rows);
  assert.deepEqual(new Set(sent.map((s) => s.id)), new Set(sessions.map((s) => s.id)));
  assert.deepEqual(sent.find((s) => s.id === 's-00007'), sessions[7], 'rows are the stored records');
  assert.ok(store.reads.every((r) => r.fromDay === undefined), 'a full run reads every session');
  assert.equal(host.disconnected, true);
  assert.deepEqual(result, { full: true, pages: 3, rows: 1203, state: store.state });
  assert.deepEqual(store.state, { lastOkAt: NOW + 1, lastFullAt: NOW, error: null });
});

test('a later run sends only the sessions of the last 14 days, read by day', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome);
  const sessions = makeSessions(600, { daysBack: 60 });
  const lastFullAt = NOW - 2 * DAY_MS;
  const store = memoryStore(sessions, { lastOkAt: NOW - 3600_000, lastFullAt, error: null });
  const hub = createHubPush({ chrome, store, now: () => NOW });

  const result = await hub.run();

  assert.deepEqual(store.reads, [{ fromDay: '2026-12-16' }]);
  const expected = sessions.filter((s) => s.day >= '2026-12-16');
  assert.equal(expected.length, 140);
  const pages = rowsOf(host.posted);
  assert.deepEqual(pages.map((m) => m.id), [0]);
  assert.deepEqual(pages[0].rows.map((s) => s.id).sort(), expected.map((s) => s.id).sort());
  assert.equal(result.full, false);
  assert.deepEqual(store.state, { lastOkAt: NOW, lastFullAt, error: null }, 'lastFullAt is left as it was');
});

test('no second page is sent before the acknowledgement of the first', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome, { answer: () => undefined });
  const store = memoryStore(makeSessions(1100, { daysBack: 400 }), undefined);
  const hub = createHubPush({ chrome, store, now: () => NOW });

  const running = hub.run();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.deepEqual(host.posted.map((m) => m.id), [0], 'only the first page until it is acknowledged');

  host.reply({ type: 'ack', id: 0 });
  for (let i = 0; i < 5; i += 1) await settle();
  assert.deepEqual(host.posted.map((m) => m.id), [0, 1]);

  host.reply({ type: 'ack', id: 1 });
  for (let i = 0; i < 5; i += 1) await settle();
  assert.deepEqual(host.posted.map((m) => m.id), [0, 1, 2]);

  host.reply({ type: 'ack', id: 2 });
  const result = await running;
  assert.equal(result.pages, 3);
  assert.equal(store.state.lastFullAt, NOW);
});

test('a missing host ends the run with the error stored and the times left as they were', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome, { missing: true });
  const before = { lastOkAt: NOW - 5 * 3600_000, lastFullAt: NOW - 8 * DAY_MS, error: null };
  const store = memoryStore(makeSessions(30), structuredClone(before));
  const hub = createHubPush({ chrome, store, now: () => NOW });

  const result = await hub.run();

  assert.equal(host.connects.length, 1);
  assert.equal(store.state.lastOkAt, before.lastOkAt);
  assert.equal(store.state.lastFullAt, before.lastFullAt);
  assert.match(store.state.error, /Specified native messaging host not found/);
  assert.deepEqual(result.state, store.state);
  assert.equal(hubPushText(store.state), 'Archivio personale: ultimo invio 29/12/2026 alle 07:00');
});

test('connectNative throwing is stored as an error too, and run never rejects', async () => {
  const { chrome } = createFakeChrome();
  chrome.runtime.connectNative = () => {
    throw new Error('Access to the specified native messaging host is forbidden.');
  };
  const store = memoryStore(makeSessions(3), undefined);
  const result = await createHubPush({ chrome, store, now: () => NOW }).run();
  assert.match(store.state.error, /forbidden/);
  assert.equal(store.state.lastOkAt, null);
  assert.equal(result.pages, 0);

  const failing = memoryStore([], undefined);
  failing.getState = async () => {
    throw new Error('database closed');
  };
  installHost(chrome);
  assert.deepEqual(await createHubPush({ chrome, store: failing, now: () => NOW }).run(), { error: 'database closed' });
});

test('an error reply ends the run and is stored as an error', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome, {
    answer: (message) => ({ type: 'error', error: 'too many rows', id: message.id }),
  });
  const store = memoryStore(makeSessions(700, { daysBack: 400 }), undefined);
  await createHubPush({ chrome, store, now: () => NOW }).run();

  assert.deepEqual(host.posted.map((m) => m.id), [0], 'no page after the error');
  assert.equal(host.disconnected, true);
  assert.match(store.state.error, /too many rows/);
  assert.equal(store.state.lastOkAt, null);
  assert.equal(store.state.lastFullAt, null);
});

test('an interrupted full run leaves lastFullAt unchanged', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome, {
    answer: (message, h) => {
      if (message.id === 0) return { type: 'ack', id: 0 };
      setImmediate(() => h.disconnect());
      return undefined;
    },
  });
  const before = { lastOkAt: NOW - DAY_MS, lastFullAt: NOW - 9 * DAY_MS, error: null };
  const store = memoryStore(makeSessions(1200, { daysBack: 400 }), structuredClone(before));
  const result = await createHubPush({ chrome, store, now: () => NOW }).run();

  assert.equal(result.full, true);
  assert.deepEqual(host.posted.map((m) => m.id), [0, 1]);
  assert.equal(result.pages, 1);
  assert.equal(store.state.lastFullAt, before.lastFullAt);
  assert.equal(store.state.lastOkAt, before.lastOkAt);
  assert.match(store.state.error, /closed the connection/);
  // The next run is a full one again.
  assert.equal(hubPushPlan(store.state, NOW).full, true);
});

test('30 seconds without an answer end the run', async () => {
  const { chrome } = createFakeChrome();
  installHost(chrome, { answer: () => undefined });
  const timers = [];
  const store = memoryStore(makeSessions(10), undefined);
  const hub = createHubPush({
    chrome,
    store,
    now: () => NOW,
    timers: { set: (fn, ms) => timers.push({ fn, ms }) - 1, clear: (i) => { timers[i].cleared = true; } },
  });
  const running = hub.run();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 30_000);
  timers[0].fn();
  await running;
  assert.match(store.state.error, /did not answer within 30 s/);
  assert.equal(store.state.lastOkAt, null);
});

test('with nothing to send, a ping checks the archive is there', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome);
  const store = memoryStore([], { lastFullAt: NOW - DAY_MS, lastOkAt: NOW - DAY_MS, error: 'old' });
  await createHubPush({ chrome, store, now: () => NOW }).run();
  assert.deepEqual(host.posted, [{ type: 'ping' }]);
  assert.deepEqual(store.state, { lastOkAt: NOW, lastFullAt: NOW - DAY_MS, error: null });
});

test('two runs asked at once share one connection', async () => {
  const { chrome } = createFakeChrome();
  const host = installHost(chrome);
  const store = memoryStore(makeSessions(5), undefined);
  const hub = createHubPush({ chrome, store, now: () => NOW });
  const [a, b] = await Promise.all([hub.run(), hub.run()]);
  assert.equal(a, b);
  assert.equal(host.connects.length, 1);
});

test('register creates the hourly alarm and runs on the alarm and when Chrome starts', async () => {
  const { chrome, state } = createFakeChrome();
  const host = installHost(chrome);
  const store = memoryStore(makeSessions(5), undefined);
  await createHubPush({ chrome, store, now: () => NOW }).register();
  assert.equal(state.alarms.get(HUB_PUSH_ALARM).periodInMinutes, HUB_PUSH_PERIOD_MIN);

  await chrome.alarms.onAlarm.dispatch({ name: 'something-else' });
  assert.equal(host.connects.length, 0);
  await chrome.alarms.onAlarm.dispatch({ name: HUB_PUSH_ALARM });
  assert.equal(host.connects.length, 1);
  await chrome.runtime.onStartup.dispatch();
  assert.equal(host.connects.length, 2);
  assert.equal(store.sessions.length, 5, 'a run never deletes a session');
});
