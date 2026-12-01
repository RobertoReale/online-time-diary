import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  WEEKDAYS,
  parsePeriod,
  periodQuery,
  previousPeriod,
  nextPeriod,
  currentPeriod,
  periodLabel,
  previousName,
  dayLabel,
  comparedDays,
  elapsedDays,
  periodTotals,
  periodChannels,
  categoryStack,
  weekdayHourMap,
  youtubeHours,
  formatChange,
  comparisonLines,
  missingSummaryDays,
  monthChoices,
} from '../dashboard/period-model.js';
import { categoryColor } from '../shared/categories.js';

const TODAY = '2026-11-18'; // Wednesday

function at(year, monthIndex, date, hours, minutes = 0) {
  return new Date(year, monthIndex, date, hours, minutes).getTime();
}

function summary(day, fields = {}) {
  return {
    day,
    totalSec: 0,
    byCategory: {},
    byDevice: { pc: 0, phone: 0 },
    byHour: new Array(24).fill(0),
    topDomains: [],
    youtube: { watchedSec: 0, videos: 0, shorts: 0, backgroundSec: 0, topChannels: [] },
    firstActivity: null,
    lastActivity: null,
    ...fields,
  };
}

test('WEEKDAYS starts on Monday and ends on Sunday', () => {
  assert.deepEqual(
    WEEKDAYS.map((d) => [d.short, d.name]),
    [
      ['lun', 'lunedì'],
      ['mar', 'martedì'],
      ['mer', 'mercoledì'],
      ['gio', 'giovedì'],
      ['ven', 'venerdì'],
      ['sab', 'sabato'],
      ['dom', 'domenica'],
    ],
  );
});

test('monthChoices: every month with data up to today, and the current one, newest first', () => {
  const days = ['2025-11-29', '2026-11-03', '2026-02-14', '2025-11-01', '2026-11-30', 'not-a-day', '2026-02-30', null];
  assert.deepEqual(monthChoices(days, TODAY), [
    { value: '2026-11', label: 'novembre 2026' },
    { value: '2026-02', label: 'febbraio 2026' },
    { value: '2025-11', label: 'novembre 2025' },
  ]);
  // Without data there is still the current month; a day after today is not offered.
  assert.deepEqual(monthChoices([], TODAY), [{ value: '2026-11', label: 'novembre 2026' }]);
  assert.deepEqual(monthChoices(['2026-12-01'], TODAY), [{ value: '2026-11', label: 'novembre 2026' }]);
  // Each value is a period the view can open.
  const [, february] = monthChoices(days, TODAY);
  assert.equal(parsePeriod(`mese=${february.value}`, TODAY).first, '2026-02-01');
});

test('parsePeriod and periodQuery handle week, month and invalid queries', () => {
  const defaultWeek = parsePeriod('', TODAY);
  assert.equal(defaultWeek.kind, 'week');
  assert.equal(defaultWeek.first, '2026-11-16');
  assert.equal(defaultWeek.last, '2026-11-22');
  assert.equal(defaultWeek.days.length, 7);
  assert.equal(periodQuery(defaultWeek), 'settimana=2026-11-16');

  const midWeek = parsePeriod('settimana=2026-11-12', TODAY);
  assert.equal(midWeek.first, '2026-11-09');
  assert.equal(midWeek.last, '2026-11-15');
  assert.deepEqual(parsePeriod(periodQuery(midWeek), TODAY), midWeek);

  const month = parsePeriod('mese=2026-11', TODAY);
  assert.equal(month.kind, 'month');
  assert.equal(month.first, '2026-11-01');
  assert.equal(month.last, '2026-11-30');
  assert.equal(month.days.length, 30);
  assert.equal(periodQuery(month), 'mese=2026-11');
  assert.deepEqual(parsePeriod(periodQuery(month), TODAY), month);

  const leapFeb = parsePeriod('mese=2024-02', TODAY);
  assert.equal(leapFeb.last, '2024-02-29');

  // Invalid date or month falls back to today's week.
  assert.deepEqual(parsePeriod('settimana=2026-02-30', TODAY), defaultWeek);
  assert.deepEqual(parsePeriod('mese=2026-13', TODAY), defaultWeek);
  assert.deepEqual(parsePeriod('foo=bar', TODAY), defaultWeek);
});

test('previousPeriod, nextPeriod and currentPeriod step across month and year boundaries', () => {
  const week = parsePeriod('settimana=2026-12-28', TODAY);
  assert.equal(week.first, '2026-12-28');
  assert.equal(week.last, '2027-01-03');
  assert.equal(previousPeriod(week).first, '2026-12-21');
  assert.equal(nextPeriod(week).first, '2027-01-04');

  const jan = parsePeriod('mese=2026-01', TODAY);
  const dec = previousPeriod(jan);
  assert.equal(dec.first, '2025-12-01');
  assert.equal(dec.last, '2025-12-31');
  assert.equal(nextPeriod(dec).first, '2026-01-01');

  assert.equal(currentPeriod('week', TODAY).first, '2026-11-16');
  assert.equal(currentPeriod('month', TODAY).first, '2026-11-01');
});

test('periodLabel, previousName and dayLabel format Italian dates', () => {
  assert.equal(periodLabel(parsePeriod('settimana=2026-11-16', TODAY)), '16–22 novembre 2026');
  assert.equal(periodLabel(parsePeriod('settimana=2026-11-30', TODAY)), '30 novembre – 6 dicembre 2026');
  assert.equal(periodLabel(parsePeriod('settimana=2026-12-28', TODAY)), '28 dicembre 2026 – 3 gennaio 2027');
  assert.equal(periodLabel(parsePeriod('mese=2026-11', TODAY)), 'novembre 2026');

  assert.equal(previousName({ kind: 'week' }), 'la settimana precedente');
  assert.equal(previousName({ kind: 'month' }), 'il mese precedente');
  assert.equal(dayLabel('2026-11-16'), 'lun 16');
  assert.equal(dayLabel('2026-11-22'), 'dom 22');
});

test('comparedDays aligns elapsed days for ongoing periods and full periods for past ones', () => {
  const currentWeek = parsePeriod('settimana=2026-11-16', TODAY);
  const prevWeek = previousPeriod(currentWeek);

  // Ongoing week (Wednesday = 3 elapsed days).
  const ongoing = comparedDays(currentWeek, prevWeek, '2026-11-18');
  assert.equal(ongoing.partial, true);
  assert.deepEqual(ongoing.current, ['2026-11-16', '2026-11-17', '2026-11-18']);
  assert.deepEqual(ongoing.previous, ['2026-11-09', '2026-11-10', '2026-11-11']);

  // Completed week.
  const completed = comparedDays(currentWeek, prevWeek, '2026-11-23');
  assert.equal(completed.partial, false);
  assert.deepEqual(completed.current, currentWeek.days);
  assert.deepEqual(completed.previous, prevWeek.days);

  // Future week.
  const future = comparedDays(nextPeriod(currentWeek), currentWeek, '2026-11-18');
  assert.equal(future.partial, true);
  assert.deepEqual(future.current, []);
  assert.deepEqual(future.previous, []);

  assert.deepEqual(elapsedDays(currentWeek.days, '2026-11-17'), ['2026-11-16', '2026-11-17']);
});

test('periodTotals and periodChannels aggregate summaries across days', () => {
  const summaries = new Map([
    [
      '2026-11-16',
      summary('2026-11-16', {
        totalSec: 3600,
        byDevice: { pc: 3000, phone: 600 },
        byCategory: { studio: 2400, intrattenimento: 1200 },
        youtube: {
          watchedSec: 1100,
          backgroundSec: 300,
          topChannels: [
            { channel: 'Canale B', sec: 700 },
            { channel: 'Canale A', sec: 400 },
          ],
        },
      }),
    ],
    [
      '2026-11-17',
      summary('2026-11-17', {
        totalSec: 1800,
        byDevice: { pc: 1800, phone: 0 },
        byCategory: { studio: 600, lavoro: 1200 },
        youtube: {
          watchedSec: 600,
          backgroundSec: 0,
          topChannels: [
            { channel: 'Canale A', sec: 500 },
            { channel: 'Canale C', sec: 100 },
          ],
        },
      }),
    ],
  ]);

  const totals = periodTotals(['2026-11-16', '2026-11-17', '2026-11-18'], summaries);
  assert.deepEqual(totals, {
    totalSec: 5400,
    byDevice: { pc: 4800, phone: 600 },
    byCategory: { studio: 3000, intrattenimento: 1200, lavoro: 1200 },
    youtube: { watchedSec: 1700, backgroundSec: 300 },
  });

  assert.deepEqual(periodChannels(['2026-11-16', '2026-11-17'], summaries), [
    { channel: 'Canale A', sec: 900 },
    { channel: 'Canale B', sec: 700 },
    { channel: 'Canale C', sec: 100 },
  ]);
  assert.equal(periodChannels(['2026-11-16', '2026-11-17'], summaries, 2).length, 2);
});

test('categoryStack orders categories largest-first with fixed colours and daily slices', () => {
  const days = ['2026-11-16', '2026-11-17'];
  const summaries = new Map([
    ['2026-11-16', summary('2026-11-16', { byCategory: { studio: 1000, social: 2000, lavoro: 0 } })],
    ['2026-11-17', summary('2026-11-17', { byCategory: { studio: 1500 } })],
  ]);
  assert.deepEqual(categoryStack(days, summaries), {
    labels: ['lun 16', 'mar 17'],
    datasets: [
      { category: 'studio', color: categoryColor('studio'), sec: [1000, 1500] },
      { category: 'social', color: categoryColor('social'), sec: [2000, 0] },
    ],
  });
  const custom = new Map([['studio', '#abcdef']]);
  assert.equal(categoryStack(days, summaries, custom).datasets[0].color, '#abcdef');
});

test('weekdayHourMap sums byHour into Monday..Sunday rows and tracks maxSec', () => {
  const h1 = new Array(24).fill(0);
  h1[9] = 1200;
  h1[10] = 600;
  const h2 = new Array(24).fill(0);
  h2[9] = 900;
  const h3 = new Array(24).fill(0);
  h3[21] = 1800;

  const summaries = new Map([
    ['2026-11-09', summary('2026-11-09', { byHour: h1 })], // Monday
    ['2026-11-16', summary('2026-11-16', { byHour: h2 })], // Monday
    ['2026-11-15', summary('2026-11-15', { byHour: h3 })], // Sunday
  ]);
  const map = weekdayHourMap(['2026-11-09', '2026-11-15', '2026-11-16', '2026-11-17'], summaries);
  assert.equal(map.rows.length, 7);
  assert.equal(map.rows[0].short, 'lun');
  assert.equal(map.rows[0].hours[9], 2100);
  assert.equal(map.rows[0].hours[10], 600);
  assert.equal(map.rows[6].short, 'dom');
  assert.equal(map.rows[6].hours[21], 1800);
  assert.equal(map.maxSec, 2100);
});

test('youtubeHours sums video playback by local hour across days', () => {
  const sessions = [
    {
      id: 'v1',
      day: '2026-11-16',
      start: at(2026, 10, 16, 10, 0),
      end: at(2026, 10, 16, 10, 20),
      yt: { videoId: 'a', watchedSec: 900 },
    },
    {
      id: 'v2',
      day: '2026-11-17',
      start: at(2026, 10, 17, 10, 30),
      end: at(2026, 10, 17, 11, 30),
      yt: { videoId: 'b', watchedSec: 1200 },
    },
    {
      id: 'other',
      day: '2026-11-18',
      start: at(2026, 10, 18, 10, 0),
      end: at(2026, 10, 18, 10, 30),
      yt: { videoId: 'c', watchedSec: 1500 },
    },
  ];
  const hours = youtubeHours(['2026-11-16', '2026-11-17'], sessions);
  assert.equal(hours.length, 24);
  assert.equal(hours[10], 900 + 600);
  assert.equal(hours[11], 600);
});

test('formatChange and comparisonLines format signs, units and category deltas', () => {
  assert.equal(formatChange(0), '±0 min');
  assert.equal(formatChange(20), '±0 min');
  assert.equal(formatChange(45 * 60), '+45 min');
  assert.equal(formatChange(-15 * 60), '−15 min');
  assert.equal(formatChange(3 * 3600), '+3 h');
  assert.equal(formatChange(-(3600 + 5 * 60)), '−1 h 05 min');

  const lines = comparisonLines(
    { totalSec: 5 * 3600, byCategory: { intrattenimento: 4 * 3600, studio: 3600, social: 120 }, youtube: { watchedSec: 5 * 3600 } },
    { totalSec: 3 * 3600, byCategory: { intrattenimento: 1 * 3600, studio: 2 * 3600, social: 100 }, youtube: { watchedSec: 2 * 3600 } },
  );
  assert.deepEqual(
    lines.map((l) => [l.key, l.text]),
    [
      ['total', '+2 h in totale'],
      ['youtube', '+3 h di YouTube'],
      ['category:intrattenimento', '+3 h di intrattenimento'],
      ['category:studio', '−1 h di studio'],
    ],
  );
});

test('missingSummaryDays returns only days up to today absent from summaries', () => {
  const summaries = new Map([['2026-11-16', summary('2026-11-16')]]);
  assert.deepEqual(
    missingSummaryDays(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19'], summaries, '2026-11-18'),
    ['2026-11-17', '2026-11-18'],
  );
});
