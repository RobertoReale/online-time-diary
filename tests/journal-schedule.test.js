import { test } from 'node:test';
import assert from 'node:assert/strict';

import { JOURNAL_ALARM, createJournalScheduler } from '../background/journal-schedule.js';
import { createFakeChrome } from './helpers/fake-chrome.js';

/** A store kept in memory: `days` have data, `journals` maps day to its stored row. */
function memoryStore(days, journals = {}) {
  const built = [];
  return {
    built,
    rows: journals,
    async sessionDays() {
      return [...days];
    },
    async journals() {
      return Object.values(journals);
    },
    async build(day, builtAt) {
      built.push(day);
      journals[day] = { day, text: `# Diario ${day}\n`, builtAt };
    },
  };
}

function clockAt(...parts) {
  let value = new Date(...parts).getTime();
  const clock = () => value;
  clock.set = (...next) => {
    value = new Date(...next).getTime();
  };
  return clock;
}

test('register sets the 00:05 alarm once and keeps an existing one', async () => {
  const { chrome, state } = createFakeChrome();
  const now = clockAt(2026, 10, 30, 16, 0);
  await createJournalScheduler({ chrome, store: memoryStore([]), now }).register();
  assert.deepEqual(state.alarms.get(JOURNAL_ALARM), { name: JOURNAL_ALARM, when: new Date(2026, 11, 1, 0, 5).getTime() });

  state.alarms.set(JOURNAL_ALARM, { name: JOURNAL_ALARM, when: 7 });
  await createJournalScheduler({ chrome, store: memoryStore([]), now }).register();
  assert.equal(state.alarms.get(JOURNAL_ALARM).when, 7);
});

test('start-up catch-up builds every past day with data and no complete journal, never today', async () => {
  const { chrome } = createFakeChrome();
  const now = clockAt(2026, 10, 30, 9, 0);
  const store = memoryStore(['2026-11-30', '2026-11-27', '2026-11-28', '2026-11-25'], {
    // Complete: built after its day ended.
    '2026-11-25': { day: '2026-11-25', text: 'x', builtAt: new Date(2026, 10, 26, 0, 5).getTime() },
    // Built during its day, on request: rebuilt.
    '2026-11-28': { day: '2026-11-28', text: 'x', builtAt: new Date(2026, 10, 28, 18, 0).getTime() },
  });
  await createJournalScheduler({ chrome, store, now }).register();
  await chrome.runtime.onStartup.dispatch();
  assert.deepEqual(store.built, ['2026-11-27', '2026-11-28']);
  assert.equal(store.rows['2026-11-27'].builtAt, now());

  // A second start finds nothing missing.
  await chrome.runtime.onInstalled.dispatch({ reason: 'update' });
  assert.deepEqual(store.built, ['2026-11-27', '2026-11-28']);
});

test('the 00:05 alarm rebuilds yesterday, catches up, and sets the next alarm', async () => {
  const { chrome, state } = createFakeChrome();
  const now = clockAt(2026, 10, 30, 0, 2);
  const store = memoryStore(['2026-11-28', '2026-11-29']);
  const scheduler = createJournalScheduler({ chrome, store, now });
  await scheduler.register();
  // Built at 00:02 by the start-up catch-up: complete, yet rebuilt at 00:05.
  await scheduler.catchUp();
  assert.deepEqual(store.built, ['2026-11-28', '2026-11-29']);

  now.set(2026, 10, 30, 0, 5);
  await chrome.alarms.onAlarm.dispatch({ name: 'history-sync' });
  assert.deepEqual(store.built, ['2026-11-28', '2026-11-29']);
  await chrome.alarms.onAlarm.dispatch({ name: JOURNAL_ALARM });
  assert.deepEqual(store.built, ['2026-11-28', '2026-11-29', '2026-11-29']);
  assert.equal(store.rows['2026-11-29'].builtAt, now());
  assert.equal(state.alarms.get(JOURNAL_ALARM).when, new Date(2026, 11, 1, 0, 5).getTime());
});

test('the alarm builds nothing for a yesterday without data', async () => {
  const { chrome } = createFakeChrome();
  const now = clockAt(2026, 10, 30, 0, 5);
  const store = memoryStore(['2026-11-30']);
  const scheduler = createJournalScheduler({ chrome, store, now });
  assert.deepEqual(await scheduler.daily(), []);
  assert.deepEqual(store.built, []);
});

test('builds never run at the same time', async () => {
  const { chrome } = createFakeChrome();
  const now = clockAt(2026, 10, 30, 9, 0);
  let running = 0;
  let overlap = false;
  const base = memoryStore(['2026-11-28', '2026-11-29']);
  const store = {
    ...base,
    
    async build(day, builtAt) {
      running += 1;
      if (running > 1) overlap = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await base.build(day, builtAt);
      running -= 1;
    },
  };
  const scheduler = createJournalScheduler({ chrome, store, now });
  const [first, second] = await Promise.all([scheduler.catchUp(), scheduler.catchUp()]);
  assert.equal(overlap, false);
  assert.deepEqual(first, ['2026-11-28', '2026-11-29']);
  assert.deepEqual(second, []);
});
