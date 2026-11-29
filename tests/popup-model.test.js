import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ONE_HOUR_MS,
  activePause,
  pauseStatusText,
  pauseUntilFor,
  popupSummary,
} from '../popup/popup-model.js';
import { categoryColor } from '../shared/categories.js';

const at = (hour, minute = 0, dayOffset = 0) =>
  new Date(2026, 10, 29 + dayOffset, hour, minute).getTime();

test('popupSummary extracts today total time, top category with fixed colour, and YouTube minutes', () => {
  const summary = {
    day: '2026-11-29',
    totalSec: 4500,
    byCategory: {
      studio: 1800,
      intrattenimento: 2700,
      lavoro: 0,
    },
    youtube: {
      watchedSec: 1850,
      videos: 2,
      shorts: 1,
      backgroundSec: 0,
      topChannels: [],
    },
  };

  assert.deepEqual(popupSummary(summary), {
    total: { sec: 4500, text: '1 h 15 min' },
    topCategory: {
      name: 'intrattenimento',
      sec: 2700,
      color: categoryColor('intrattenimento'),
    },
    youtube: { minutes: 31, text: '31 min' },
  });
});

test('popupSummary handles missing or empty summary gracefully', () => {
  assert.deepEqual(popupSummary(undefined), {
    total: { sec: 0, text: '0 min' },
    topCategory: null,
    youtube: { minutes: 0, text: '0 min' },
  });
  assert.deepEqual(popupSummary({ totalSec: 0, byCategory: {}, youtube: { watchedSec: 0 } }), {
    total: { sec: 0, text: '0 min' },
    topCategory: null,
    youtube: { minutes: 0, text: '0 min' },
  });
});

test('popupSummary breaks category ties alphabetically like categoryBars', () => {
  const summary = {
    totalSec: 1200,
    byCategory: { lavoro: 600, informazione: 600 },
    youtube: { watchedSec: 0 },
  };
  assert.equal(popupSummary(summary).topCategory.name, 'informazione');
});

test('pauseUntilFor computes 1 hour ahead or next local midnight', () => {
  const now = at(14, 35);
  assert.equal(pauseUntilFor('hour', now), now + ONE_HOUR_MS);
  assert.equal(pauseUntilFor('tomorrow', now), at(0, 0, 1));
  assert.throws(() => pauseUntilFor('other', now), TypeError);
});

test('activePause returns null for missing or expired pauses and keeps active ones', () => {
  const now = at(14, 35);
  assert.equal(activePause(undefined, now), null);
  assert.equal(activePause(null, now), null);
  assert.equal(activePause({ until: now }, now), null);
  assert.equal(activePause({ until: now - 1 }, now), null);
  assert.deepEqual(activePause({ until: now + 1000 }, now), { until: now + 1000 });
  assert.deepEqual(activePause({ until: null }, now), { until: null });
});

test('pauseStatusText formats active, indefinite, same-day, tomorrow, and future-day pauses in 24h Italian', () => {
  const now = at(14, 35);
  assert.equal(pauseStatusText(undefined, now), 'Tracciamento attivo');
  assert.equal(pauseStatusText({ until: now - 10 }, now), 'Tracciamento attivo');
  assert.equal(pauseStatusText({ until: null }, now), 'Tracciamento in pausa');
  assert.equal(pauseStatusText({ until: at(15, 35) }, now), 'In pausa fino alle 15:35');
  assert.equal(pauseStatusText({ until: at(0, 0, 1) }, now), 'In pausa fino a domani alle 00:00');
  assert.equal(pauseStatusText({ until: at(9, 15, 2) }, now), 'In pausa fino al 2026-12-01 09:15');
});
