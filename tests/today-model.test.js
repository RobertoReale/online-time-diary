import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TOP_SHOWN,
  formatDuration,
  formatClock,
  dayBounds,
  daySessions,
  todayStats,
  devicesSec,
  timelineBlocks,
  timelineLanes,
  deviceOf,
  deviceLabel,
  hourTicks,
  categoryBars,
  topVideos,
  sessionRows,
} from '../dashboard/today-model.js';
import { CATEGORIES, OTHER_CATEGORY_COLOR, categoryColor } from '../shared/categories.js';
import { DEFAULT_CATEGORY } from '../background/sessions.js';
import { computeDaySummary } from '../background/summary.js';

const DAY = '2026-11-29';

/** Local time on 29 November 2026 (unit tests use local Date constructors, PLAN.md 1). */
function at(hours, minutes, seconds = 0) {
  return new Date(2026, 10, 29, hours, minutes, seconds).getTime();
}

let nextId = 0;

function session(start, end, fields = {}) {
  return {
    id: `s${++nextId}`,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: DAY,
    device: 'pc',
    source: 'tab',
    url: 'https://example.com/',
    domain: 'example.com',
    title: 'Pagina',
    mode: 'foreground',
    category: 'studio',
    yt: null,
    ...fields,
  };
}

function video(start, end, yt = {}, fields = {}) {
  return session(start, end, {
    source: 'youtube',
    domain: 'youtube.com',
    title: 'Un video',
    category: 'intrattenimento',
    yt: { videoId: 'v1', channel: 'Canale', isShort: false, watchedSec: 600, ...yt },
    ...fields,
  });
}

test('categories: the eleven of spec B4, each with its own fixed colour, the default included', () => {
  assert.deepEqual(
    CATEGORIES.map((c) => c.name),
    [
      'studio',
      'lavoro',
      'sviluppo e tecnologia',
      'informazione',
      'intrattenimento',
      'social',
      'musica e podcast',
      'comunicazione',
      'shopping',
      'servizi e utilità',
      'non classificato',
    ],
  );
  assert.ok(CATEGORIES.some((c) => c.name === DEFAULT_CATEGORY));
  const colors = CATEGORIES.map((c) => c.color);
  assert.equal(new Set(colors).size, colors.length, 'two categories share a colour');
  for (const color of colors) assert.match(color, /^#[0-9a-f]{6}$/);
  assert.ok(!colors.includes(OTHER_CATEGORY_COLOR));
  assert.equal(categoryColor('studio'), '#4e79a7');
  assert.equal(categoryColor('una categoria nuova'), OTHER_CATEGORY_COLOR);
  // Modules run in strict mode: writing to a frozen entry throws.
  assert.throws(() => {
    CATEGORIES[0].color = '#000000';
  });
});

test('formatDuration: seconds under a minute, then minutes, then hours with two-digit minutes', () => {
  assert.equal(formatDuration(0), '0 min');
  assert.equal(formatDuration(undefined), '0 min');
  assert.equal(formatDuration(45), '45 s');
  assert.equal(formatDuration(59.6), '1 min');
  assert.equal(formatDuration(600), '10 min');
  assert.equal(formatDuration(3599), '1 h 00 min');
  assert.equal(formatDuration(7500), '2 h 05 min');
  assert.equal(formatDuration(36000), '10 h 00 min');
});

test('formatClock and dayBounds use local time', () => {
  assert.equal(formatClock(at(9, 5)), '09:05');
  assert.equal(formatClock(at(23, 59)), '23:59');
  assert.deepEqual(dayBounds(DAY), { start: at(0, 0), end: new Date(2026, 10, 30).getTime() });
});

test('todayStats: total, PC / phone, YouTube minutes and videos from the summary', () => {
  const sessions = [
    session(at(9, 0), at(9, 30)),
    session(at(13, 0), at(13, 45), { device: 'phone' }),
    video(at(10, 0), at(10, 20), { videoId: 'a', watchedSec: 1190 }),
    video(at(10, 20), at(10, 50), { videoId: 'b', watchedSec: 1500 }),
    video(at(11, 0), at(11, 1), { videoId: 'c', isShort: true, watchedSec: 50 }),
  ];
  const summary = computeDaySummary(DAY, sessions);
  assert.deepEqual(todayStats(summary), {
    total: { sec: 7560, text: '2 h 06 min' },
    devices: {
      pcSec: 4860,
      phoneSec: 2700,
      unknownSec: 0,
      pcText: '1 h 21 min',
      phoneText: '45 min',
      unknownText: '0 min',
      label: 'PC / telefono',
      text: '1 h 21 min / 45 min',
    },
    youtube: { minutes: 46, text: '46 min' },
    videos: { count: 2, text: '2' },
  });
  // A day with nothing recorded yet.
  assert.deepEqual(todayStats(computeDaySummary(DAY, [])), {
    total: { sec: 0, text: '0 min' },
    devices: {
      pcSec: 0,
      phoneSec: 0,
      unknownSec: 0,
      pcText: '0 min',
      phoneText: '0 min',
      unknownText: '0 min',
      label: 'PC / telefono',
      text: '0 min / 0 min',
    },
    youtube: { minutes: 0, text: '0 min' },
    videos: { count: 0, text: '0' },
  });
});

test('daySessions keeps what the summary counts, in time order', () => {
  const late = session(at(15, 0), at(15, 10));
  const early = session(at(9, 0), at(9, 10));
  const sameStart = session(at(9, 0), at(9, 5));
  const otherDay = session(at(8, 0), at(8, 10), { day: '2026-11-28' });
  const empty = session(at(10, 0), at(10, 0));
  const broken = session(at(11, 0), Number.NaN);
  assert.deepEqual(
    daySessions(DAY, [late, early, otherDay, empty, broken, sameStart]).map((s) => s.id),
    [sameStart.id, early.id, late.id],
  );
  assert.deepEqual(daySessions(DAY, undefined), []);
});

test('todayStats: the time of an unknown device is a third number, named in the label', () => {
  const sessions = [
    session(at(9, 0), at(9, 30)),
    session(at(13, 0), at(13, 45), { device: 'phone' }),
    session(at(20, 0), at(21, 0), { device: 'unknown', estimated: true }),
  ];
  const { devices } = todayStats(computeDaySummary(DAY, sessions));
  assert.equal(devices.unknownSec, 3600);
  assert.equal(devices.label, 'PC / telefono / sconosciuto');
  assert.equal(devices.text, '30 min / 45 min / 1 h 00 min');
});

test('devicesSec: every device other than the PC and the phone counts as unknown', () => {
  assert.deepEqual(devicesSec({ pc: 10, phone: 20, unknown: 30, tablet: 5 }), { pc: 10, phone: 20, unknown: 35 });
  assert.deepEqual(devicesSec(undefined), { pc: 0, phone: 0, unknown: 0 });
});

test('deviceOf and deviceLabel: PC, Telefono, and Sconosciuto for anything else', () => {
  assert.deepEqual(
    [{ device: 'pc' }, { device: 'phone' }, { device: 'unknown' }, {}, null].map(deviceOf),
    ['pc', 'phone', 'unknown', 'unknown', 'unknown'],
  );
  assert.deepEqual(['pc', 'phone', 'unknown', 'tablet'].map(deviceLabel), ['PC', 'Telefono', 'Sconosciuto', 'Sconosciuto']);
});

test('timelineLanes: a third lane "Sconosciuto" only on a day with a session of an unknown device', () => {
  const pc = session(at(6, 0), at(7, 0));
  const unknown = session(at(20, 0), at(21, 0), { device: 'unknown' });
  const unknownOtherDay = session(at(20, 0), at(21, 0), { device: 'unknown', day: '2026-11-28' });
  assert.deepEqual(timelineLanes(DAY, [pc, unknownOtherDay]), ['pc', 'phone']);
  assert.deepEqual(timelineLanes(DAY, [pc, unknown]), ['pc', 'phone', 'unknown']);
  assert.deepEqual(timelineLanes(DAY, []), ['pc', 'phone']);
});

test('timelineBlocks: one block per counted session, on its device lane, placed in the day', () => {
  const page = session(at(6, 0), at(12, 0), { category: 'lavoro', title: 'Relazione' });
  const phone = session(at(18, 0), at(19, 30), { device: 'phone', category: 'social', title: '' });
  const bg = video(at(11, 0), at(11, 30), {}, { mode: 'background_audio' });
  const unknown = session(at(20, 0), at(21, 0), { device: 'unknown' });
  const otherDay = session(at(1, 0), at(2, 0), { day: '2026-11-28' });
  const blocks = timelineBlocks(DAY, [phone, bg, page, unknown, otherDay]);

  assert.deepEqual(
    blocks.map((b) => [b.id, b.lane, b.category, b.color, b.background]),
    [
      [page.id, 'pc', 'lavoro', categoryColor('lavoro'), false],
      [bg.id, 'pc', 'intrattenimento', categoryColor('intrattenimento'), true],
      [phone.id, 'phone', 'social', categoryColor('social'), false],
      [unknown.id, 'unknown', 'studio', categoryColor('studio'), false],
    ],
  );
  const [first, second, third] = blocks;
  assert.equal(first.leftPct, 25);
  assert.equal(first.widthPct, 25);
  assert.ok(Math.abs(second.leftPct - (11 / 24) * 100) < 1e-9);
  assert.ok(Math.abs(third.widthPct - (1.5 / 24) * 100) < 1e-9);
  assert.equal(first.label, '06:00–12:00 · Relazione · lavoro');
  assert.equal(second.label, '11:00–11:30 · Un video · intrattenimento · in sottofondo');
  assert.equal(third.label, '18:00–19:30 · example.com · social');
});

test('timelineBlocks: a session without a category takes the default colour', () => {
  const [block] = timelineBlocks(DAY, [session(at(9, 0), at(10, 0), { category: '' })]);
  assert.equal(block.category, DEFAULT_CATEGORY);
  assert.equal(block.color, categoryColor(DEFAULT_CATEGORY));
});

test('hourTicks marks 00 to 24 every three hours across the day', () => {
  const ticks = hourTicks(DAY);
  assert.deepEqual(
    ticks.map((t) => t.label),
    ['00', '03', '06', '09', '12', '15', '18', '21', '24'],
  );
  assert.equal(ticks[0].leftPct, 0);
  assert.equal(ticks[4].leftPct, 50);
  assert.equal(ticks.at(-1).leftPct, 100);
});

test('categoryBars: categories by time, longest first, ties by name, with their colours', () => {
  const bars = categoryBars({ byCategory: { studio: 600, social: 1200, lavoro: 600, shopping: 0 } });
  assert.deepEqual(bars, [
    { category: 'social', sec: 1200, color: categoryColor('social') },
    { category: 'lavoro', sec: 600, color: categoryColor('lavoro') },
    { category: 'studio', sec: 600, color: categoryColor('studio') },
  ]);
  assert.deepEqual(categoryBars(undefined), []);
});

test('topVideos: one entry per video, its sessions added up, most watched first', () => {
  const sessions = [
    video(at(9, 0), at(9, 10), { videoId: 'a', watchedSec: 300.4, channel: null }, { title: '' }),
    video(at(9, 10), at(9, 30), { videoId: 'b', watchedSec: 900, channel: 'Canale B' }, { title: 'Video B' }),
    video(at(10, 0), at(10, 20), { videoId: 'a', watchedSec: 900, channel: 'Canale A' }, { title: 'Video A' }),
    video(at(11, 0), at(11, 1), { videoId: 's', watchedSec: undefined, isShort: true }, { title: 'Uno Short' }),
    session(at(12, 0), at(12, 30)),
  ];
  assert.deepEqual(topVideos(DAY, sessions), [
    { videoId: 'a', title: 'Video A', channel: 'Canale A', isShort: false, watchedSec: 1200 },
    { videoId: 'b', title: 'Video B', channel: 'Canale B', isShort: false, watchedSec: 900 },
    { videoId: 's', title: 'Uno Short', channel: 'Canale', isShort: true, watchedSec: 0 },
  ]);
  assert.equal(topVideos(DAY, sessions, 1).length, 1);

  const many = Array.from({ length: TOP_SHOWN + 5 }, (_, i) =>
    video(at(13, i), at(13, i + 1), { videoId: `v${i}`, watchedSec: 60 }),
  );
  assert.equal(topVideos(DAY, many).length, TOP_SHOWN);
});

test('sessionRows: the chronological list with time, length, device and category', () => {
  const rows = sessionRows(DAY, [
    session(at(13, 0), at(13, 45), { device: 'phone', title: '', domain: 'site-c.test', estimated: true }),
    video(at(9, 0), at(9, 20, 30), {}, { mode: 'background_audio' }),
  ]);
  assert.deepEqual(
    rows.map(({ id, ...row }) => row),
    [
      {
        time: '09:00–09:20',
        durationSec: 1230,
        device: 'PC',
        category: 'intrattenimento',
        color: categoryColor('intrattenimento'),
        title: 'Un video',
        domain: 'youtube.com',
        background: true,
        estimated: false,
      },
      {
        time: '13:00–13:45',
        durationSec: 2700,
        device: 'Telefono',
        category: 'studio',
        color: categoryColor('studio'),
        title: 'site-c.test',
        domain: 'site-c.test',
        background: false,
        estimated: true,
      },
    ],
  );
});

test('timelineBlocks, categoryBars and sessionRows honour a custom category colorMap', () => {
  const custom = new Map([['studio', '#123456']]);
  const s = session(at(9, 0), at(9, 30), { category: 'studio' });
  assert.equal(timelineBlocks(DAY, [s], custom)[0].color, '#123456');
  assert.equal(categoryBars({ byCategory: { studio: 1800 } }, custom)[0].color, '#123456');
  assert.equal(sessionRows(DAY, [s], custom)[0].color, '#123456');
});
