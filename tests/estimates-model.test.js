import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isEstimated,
  withoutEstimates,
  exactDaySummary,
  daySummaries,
  estimatedPart,
  estimatedTotal,
  splitCategoryBars,
  splitCategoryStack,
} from '../dashboard/estimates-model.js';
import { timelineBlocks } from '../dashboard/today-model.js';
import { computeDaySummary } from '../background/summary.js';
import { categoryColor } from '../shared/categories.js';

const DAY = '2026-11-29';
const NEXT = '2026-11-30';

/** Local time on `day` (unit tests use local Date constructors, PLAN.md 1). */
function at(hours, minutes, day = DAY) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, hours, minutes).getTime();
}

let nextId = 0;

/** A measured PC session. */
function pc(start, end, fields = {}) {
  return {
    id: `pc-${++nextId}`,
    start,
    end,
    day: DAY,
    device: 'pc',
    source: 'tab',
    domain: 'example.com',
    title: 'Pagina',
    mode: 'foreground',
    category: 'studio',
    estimated: false,
    yt: null,
    ...fields,
  };
}

/** An estimated phone session (the shape of B3a and B3b). */
function phone(start, end, fields = {}) {
  return pc(start, end, { id: `sync-${++nextId}`, device: 'phone', source: 'chrome_sync', estimated: true, ...fields });
}

test('isEstimated: only estimated === true counts as an estimate', () => {
  assert.equal(isEstimated({ estimated: true }), true);
  assert.equal(isEstimated({ estimated: false }), false);
  assert.equal(isEstimated({}), false);
  assert.equal(isEstimated({ estimated: 'true' }), false);
  assert.equal(isEstimated(null), false);
});

test('withoutEstimates keeps the measured sessions, in their order', () => {
  const a = pc(at(9, 0), at(10, 0));
  const b = phone(at(11, 0), at(11, 5));
  const c = pc(at(12, 0), at(13, 0), { estimated: undefined });
  assert.deepEqual(withoutEstimates([a, b, c]), [a, c]);
  assert.deepEqual(withoutEstimates(undefined), []);
});

test('exactDaySummary leaves out the estimates; a day without any reads as stored', () => {
  const work = pc(at(9, 0), at(10, 0));
  const visit = phone(at(18, 0), at(18, 5), { category: 'social' });
  const stored = computeDaySummary(DAY, [work, visit]);
  const exact = exactDaySummary(DAY, [work, visit], stored);
  assert.equal(stored.totalSec, 3900);
  assert.equal(exact.totalSec, 3600);
  assert.deepEqual(exact.byDevice, { pc: 3600, phone: 0 });
  assert.deepEqual(exact.byCategory, { studio: 3600 });

  const onlyPc = computeDaySummary(DAY, [work]);
  assert.equal(exactDaySummary(DAY, [work], onlyPc), onlyPc);
  // Sessions of another day do not make the day "with estimates".
  assert.equal(exactDaySummary(DAY, [work, phone(at(8, 0, NEXT), at(9, 0, NEXT), { day: NEXT })], onlyPc), onlyPc);
});

test('exactDaySummary: an estimate overlapping a measured session of its device is counted only once', () => {
  // A past-data import (M9) may estimate PC time next to what the PC measured.
  const work = pc(at(9, 0), at(10, 0));
  const guess = pc(at(9, 30), at(10, 30), { estimated: true, category: 'lavoro' });
  const full = computeDaySummary(DAY, [work, guess]);
  const exact = exactDaySummary(DAY, [work, guess], full);
  assert.equal(full.totalSec, 5400);
  assert.equal(exact.totalSec, 3600);
  assert.equal(estimatedTotal(full, exact), 1800);
});

test('daySummaries: the stored summaries with estimates, computed ones for days without one', () => {
  const work = pc(at(9, 0), at(10, 0));
  const visit = phone(at(18, 0), at(18, 10));
  const nextVisit = phone(at(8, 0, NEXT), at(8, 5, NEXT), { day: NEXT });
  const stored = new Map([[DAY, computeDaySummary(DAY, [work, visit])]]);
  const { full, exact } = daySummaries([DAY, NEXT], stored, [work, visit, nextVisit]);
  assert.equal(full.get(DAY), stored.get(DAY));
  assert.equal(full.get(DAY).totalSec, 4200);
  assert.equal(exact.get(DAY).totalSec, 3600);
  assert.equal(full.get(NEXT).totalSec, 300);
  assert.equal(exact.get(NEXT).totalSec, 0);
});

test('estimatedPart and estimatedTotal never go below zero', () => {
  assert.equal(estimatedPart(600, 400), 200);
  assert.equal(estimatedPart(400, 600), 0);
  assert.equal(estimatedPart(undefined, undefined), 0);
  assert.equal(estimatedPart(300, undefined), 300);
  assert.equal(estimatedTotal({ totalSec: 900 }, { totalSec: 600 }), 300);
  assert.equal(estimatedTotal(undefined, undefined), 0);
});

test('splitCategoryBars: each bar split into measured and estimated time, ordered by the whole bar', () => {
  const sessions = [
    pc(at(9, 0), at(9, 20), { category: 'studio' }),
    phone(at(18, 0), at(18, 30), { category: 'social' }),
    pc(at(20, 0), at(20, 10), { category: 'social' }),
  ];
  const full = computeDaySummary(DAY, sessions);
  const exact = computeDaySummary(DAY, withoutEstimates(sessions));
  assert.deepEqual(splitCategoryBars(full, exact), [
    { category: 'social', sec: 2400, exactSec: 600, estimatedSec: 1800, color: categoryColor('social') },
    { category: 'studio', sec: 1200, exactSec: 1200, estimatedSec: 0, color: categoryColor('studio') },
  ]);
  // A category made only of estimates is entirely hatched.
  const onlyPhone = computeDaySummary(DAY, [phone(at(7, 0), at(7, 5), { category: 'social' })]);
  assert.deepEqual(splitCategoryBars(onlyPhone, computeDaySummary(DAY, []))[0], {
    category: 'social',
    sec: 300,
    exactSec: 0,
    estimatedSec: 300,
    color: categoryColor('social'),
  });
  assert.deepEqual(splitCategoryBars(undefined, undefined), []);
  const custom = new Map([['social', '#123456']]);
  assert.equal(splitCategoryBars(full, exact, custom)[0].color, '#123456');
});

test('splitCategoryStack: per day, the estimated slice of each category', () => {
  const sessions = [
    pc(at(9, 0), at(9, 20), { category: 'studio' }),
    phone(at(18, 0), at(18, 30), { category: 'studio' }),
    phone(at(8, 0, NEXT), at(8, 10, NEXT), { day: NEXT, category: 'social' }),
  ];
  const { full, exact } = daySummaries([DAY, NEXT], new Map(), sessions);
  const stack = splitCategoryStack([DAY, NEXT], full, exact);
  assert.deepEqual(stack.labels, ['dom 29', 'lun 30']);
  assert.deepEqual(
    stack.datasets.map(({ category, sec, exactSec, estimatedSec }) => ({ category, sec, exactSec, estimatedSec })),
    [
      { category: 'studio', sec: [3000, 0], exactSec: [1200, 0], estimatedSec: [1800, 0] },
      { category: 'social', sec: [0, 600], exactSec: [0, 0], estimatedSec: [0, 600] },
    ],
  );
});

test('timelineBlocks flags estimated sessions, so they are drawn hatched, and says so in the label', () => {
  const work = pc(at(9, 0), at(10, 0), { title: 'Relazione' });
  const visit = phone(at(18, 0), at(18, 5), { title: 'Notizie', category: 'informazione' });
  const blocks = timelineBlocks(DAY, [visit, work]);
  assert.deepEqual(
    blocks.map((b) => [b.id, b.lane, b.estimated]),
    [
      [work.id, 'pc', false],
      [visit.id, 'phone', true],
    ],
  );
  assert.equal(blocks[0].label, '09:00–10:00 · Relazione · studio');
  assert.equal(blocks[1].label, '18:00–18:05 · Notizie · informazione · stimata');
});
