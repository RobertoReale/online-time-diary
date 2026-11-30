import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  daysInRange,
  isDay,
  journalFileName,
  journalJsonExport,
  journalPlan,
  journalStatusText,
  orderedRange,
  shiftDay,
} from '../dashboard/journal-model.js';

test('isDay accepts real days only', () => {
  assert.equal(isDay('2026-11-29'), true);
  assert.equal(isDay('2026-02-29'), false);
  assert.equal(isDay('2026-11-31'), false);
  assert.equal(isDay('29/11/2026'), false);
  assert.equal(isDay(''), false);
  assert.equal(isDay(null), false);
});

test('shiftDay moves across months and years', () => {
  assert.equal(shiftDay('2026-11-30', 1), '2026-12-01');
  assert.equal(shiftDay('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftDay('2026-11-29', 0), '2026-11-29');
});

test('daysInRange lists every day, both ends included, whatever their order', () => {
  assert.deepEqual(daysInRange('2026-11-29', '2026-12-02'), ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
  assert.deepEqual(daysInRange('2026-12-02', '2026-11-30'), ['2026-11-30', '2026-12-01', '2026-12-02']);
  assert.deepEqual(daysInRange('2026-11-29', '2026-11-29'), ['2026-11-29']);
  assert.deepEqual(orderedRange('2026-12-02', '2026-11-30'), { from: '2026-11-30', to: '2026-12-02' });
});

test('journalPlan uses complete journals, builds days with data, leaves out empty days', () => {
  const complete = { day: '2026-11-27', text: 'a', builtAt: new Date(2026, 10, 28, 0, 5).getTime() };
  const partial = { day: '2026-11-28', text: 'b', builtAt: new Date(2026, 10, 28, 12, 0).getTime() };
  const orphan = { day: '2026-11-30', text: 'c', builtAt: new Date(2026, 10, 30, 12, 0).getTime() };
  const days = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'];
  assert.deepEqual(journalPlan(days, [orphan, partial, complete], ['2026-11-27', '2026-11-28', '2026-11-29']), [
    { day: '2026-11-27', action: 'use', journal: complete },
    { day: '2026-11-28', action: 'build', journal: partial },
    { day: '2026-11-29', action: 'build', journal: null },
    { day: '2026-11-30', action: 'use', journal: orphan },
  ]);
});

test('journalStatusText says when the journal was built and whether the day was over', () => {
  assert.equal(journalStatusText(undefined, '2026-11-29'), '');
  assert.equal(
    journalStatusText({ day: '2026-11-29', text: 'x', builtAt: new Date(2026, 10, 30, 0, 5).getTime() }, '2026-11-29'),
    'Generato il 2026-11-30 alle 00:05',
  );
  assert.equal(
    journalStatusText({ day: '2026-11-29', text: 'x', builtAt: new Date(2026, 10, 29, 9, 7).getTime() }, '2026-11-29'),
    'Provvisorio: generato alle 09:07, a giornata non finita',
  );
});

test('journalFileName names one day or a range', () => {
  assert.equal(journalFileName('2026-11-29', '2026-11-29', 'md'), 'diario-2026-11-29.md');
  assert.equal(journalFileName('2026-11-30', '2026-11-28', 'json'), 'diario-2026-11-28_2026-11-30.json');
});

test('journalJsonExport holds the raw sessions, oldest first, and the summaries by day', () => {
  const sessions = [
    { id: 's-1', start: new Date(2026, 10, 29, 10).getTime(), day: '2026-11-29' },
    { id: 's-2', start: new Date(2026, 10, 28, 9).getTime(), day: '2026-11-28' },
  ];
  const summaries = [{ day: '2026-11-29', totalSec: 1 }, { day: '2026-11-28', totalSec: 2 }];
  const now = new Date(2026, 10, 30, 8, 0).getTime();
  const parsed = JSON.parse(journalJsonExport({ from: '2026-11-29', to: '2026-11-28', sessions, summaries, now }));
  assert.deepEqual(parsed, {
    exportedAt: new Date(now).toISOString(),
    from: '2026-11-28',
    to: '2026-11-29',
    sessions: [sessions[1], sessions[0]],
    summaries: [summaries[1], summaries[0]],
  });
});
