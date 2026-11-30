import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RETENTION_ALARM,
  RETENTION_CHOICES,
  RETENTION_PERIOD_MIN,
  createRetention,
  normalizeRetentionMonths,
  retentionCutoffDay,
} from '../background/retention.js';
import { createFakeChrome } from './helpers/fake-chrome.js';

const at = (...parts) => new Date(...parts).getTime();

test('normalizeRetentionMonths keeps only the offered choices; anything else is "sempre"', () => {
  for (const months of RETENTION_CHOICES) {
    assert.equal(normalizeRetentionMonths(months), months);
    assert.equal(normalizeRetentionMonths(String(months)), months);
  }
  for (const value of [undefined, null, '', 'sempre', 0, -1, 2, 1.5, '1.5', NaN, {}, [1]]) {
    assert.equal(normalizeRetentionMonths(value), null, String(value));
  }
});

test('retentionCutoffDay is the same date N months before, local time', () => {
  assert.equal(retentionCutoffDay(1, at(2026, 10, 30, 9, 0)), '2026-10-30');
  assert.equal(retentionCutoffDay(1, at(2026, 10, 30, 23, 59)), '2026-10-30');
  assert.equal(retentionCutoffDay(1, at(2026, 10, 30, 0, 0)), '2026-10-30');
  assert.equal(retentionCutoffDay(3, at(2026, 10, 30, 12, 0)), '2026-08-30');
  assert.equal(retentionCutoffDay(12, at(2026, 10, 30, 12, 0)), '2025-11-30');
  assert.equal(retentionCutoffDay(24, at(2026, 1, 5, 12, 0)), '2024-02-05');
});

test('retentionCutoffDay crosses the year and falls back to the last day of a shorter month', () => {
  assert.equal(retentionCutoffDay(1, at(2027, 0, 15, 12, 0)), '2026-12-15');
  assert.equal(retentionCutoffDay(1, at(2027, 2, 31, 12, 0)), '2027-02-28');
  assert.equal(retentionCutoffDay(1, at(2028, 2, 31, 12, 0)), '2028-02-29');
  assert.equal(retentionCutoffDay(6, at(2026, 7, 31, 12, 0)), '2026-02-28');
  assert.equal(retentionCutoffDay(3, at(2026, 4, 31, 12, 0)), '2026-02-28');
});

test('retentionCutoffDay is null for "sempre"', () => {
  assert.equal(retentionCutoffDay(null, at(2026, 10, 30)), null);
  assert.equal(retentionCutoffDay(undefined, at(2026, 10, 30)), null);
  assert.equal(retentionCutoffDay(5, at(2026, 10, 30)), null);
});

/** A store kept in memory: sessions by day, the setting in `months`. */
function memoryStore(months, days) {
  const store = {
    months,
    days: [...days],
    calls: [],
    async getMonths() {
      return store.months;
    },
    async removeSessionsBefore(day) {
      store.calls.push(day);
      const before = store.days.length;
      store.days = store.days.filter((d) => d >= day);
      return before - store.days.length;
    },
  };
  return store;
}

test('run removes the sessions of the days before the cutoff and keeps the rest', async () => {
  const { chrome } = createFakeChrome();
  const store = memoryStore(1, ['2026-09-01', '2026-10-29', '2026-10-30', '2026-11-30']);
  const retention = createRetention({ chrome, store, now: () => at(2026, 10, 30, 10, 0) });
  assert.deepEqual(await retention.run(), { months: 1, cutoff: '2026-10-30', removed: 2 });
  assert.deepEqual(store.days, ['2026-10-30', '2026-11-30']);
  assert.deepEqual(store.calls, ['2026-10-30']);
});

test('run removes nothing with "sempre" (the default) and does not touch the store', async () => {
  const { chrome } = createFakeChrome();
  const store = memoryStore(undefined, ['2020-01-01']);
  const retention = createRetention({ chrome, store, now: () => at(2026, 10, 30, 10, 0) });
  assert.deepEqual(await retention.run(), { months: null, cutoff: null, removed: 0 });
  assert.deepEqual(store.calls, []);
  assert.deepEqual(store.days, ['2020-01-01']);
});

test('register creates the daily alarm once, keeps an existing one, and the alarm applies the setting', async () => {
  const { chrome, state } = createFakeChrome();
  const store = memoryStore(3, ['2026-01-01', '2026-11-01']);
  const now = () => at(2026, 10, 30, 10, 0);
  await createRetention({ chrome, store, now }).register();
  assert.deepEqual(state.alarms.get(RETENTION_ALARM), { name: RETENTION_ALARM, periodInMinutes: RETENTION_PERIOD_MIN });
  assert.equal(RETENTION_PERIOD_MIN, 24 * 60);

  state.alarms.set(RETENTION_ALARM, { name: RETENTION_ALARM, periodInMinutes: 7 });
  await createRetention({ chrome, store, now }).register();
  assert.equal(state.alarms.get(RETENTION_ALARM).periodInMinutes, 7);

  await chrome.alarms.onAlarm.dispatch({ name: 'journal-daily' });
  assert.deepEqual(store.calls, []);
  await chrome.alarms.onAlarm.dispatch({ name: RETENTION_ALARM });
  assert.deepEqual(store.days, ['2026-11-01']);
});
