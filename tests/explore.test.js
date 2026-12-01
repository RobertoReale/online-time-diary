import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  defaultFilters,
  sessionType,
  resolveDateRange,
  filterSessions,
  totalsOf,
  groupSessions,
  sortSessions,
  filtersToHash,
  filtersFromHash,
} from '../shared/explore.js';
import { localDay } from '../shared/utils.js';

// --- fixtures ------------------------------------------------------------------------

/** A session with the record's fields; `at` is [y, m, d, h, min] local, `sec` its length. */
function session(id, at, sec, extra = {}) {
  const start = new Date(...at).getTime();
  const end = start + sec * 1000;
  return {
    id,
    start,
    end,
    durationSec: sec,
    day: localDay(start),
    device: 'pc',
    source: 'tab',
    url: `https://example.test/${id}`,
    domain: 'example.test',
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'altro',
    categorySource: 'default',
    yt: null,
    search: null,
    updatedAt: end,
    ...extra,
  };
}

function video(id, at, sec, channel, extra = {}) {
  return session(id, at, sec, {
    source: 'youtube',
    url: `https://www.youtube.com/watch?v=${id}`,
    domain: 'youtube.com',
    title: `Video ${id}`,
    category: 'intrattenimento',
    yt: { videoId: id, channel, channelUrl: null, isShort: false, videoDurationSec: sec, watchedSec: sec, maxPositionSec: sec },
    ...extra,
  });
}

const ids = (list) => list.map((s) => s.id);

/** Mulberry32: a small seeded generator, so the 2,000 sessions are the same on every run. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SITES = ['wikipedia.org', 'news.example.it', 'example.it', 'github.com', 'docs.python.org', 'meteo.it'];
const CATEGORIES = ['studio', 'lavoro', 'intrattenimento', 'social', 'notizie', 'altro'];
const CHANNELS = ['Canale Scienza', 'Musica Lofi', 'Cucina Facile', 'Storia Breve'];
const WORDS = ['ricetta', 'python', 'meteo', 'storia', 'musica', 'calcio', 'treno', 'libro'];

/** 2,000 sessions over the 60 days before 2026-11-30: pages, videos, Shorts and searches. */
function generateSessions(count = 2000, seed = 20261130) {
  const rand = seeded(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const sessions = [];
  for (let i = 0; i < count; i++) {
    const at = [2026, 9, 2 + Math.floor(rand() * 60), Math.floor(rand() * 24), Math.floor(rand() * 60)];
    const sec = 3 + Math.floor(rand() * 1800);
    const device = rand() < 0.7 ? 'pc' : 'phone';
    const kind = rand();
    const word = pick(WORDS);
    const id = `s${String(i).padStart(4, '0')}`;
    let s;
    if (kind < 0.25) {
      const channel = pick(CHANNELS);
      s = video(id, at, sec, channel, { device, title: `Video su ${word} ${i}` });
      if (rand() < 0.3) s.yt.isShort = true;
      if (rand() < 0.2) s.mode = 'background_audio';
    } else if (kind < 0.35) {
      const engine = rand() < 0.5 ? 'google' : 'youtube';
      const url =
        engine === 'google'
          ? `https://www.google.com/search?q=${word}+${i}`
          : `https://www.youtube.com/results?search_query=${word}+${i}`;
      s = session(id, at, sec, {
        device,
        url,
        domain: engine === 'google' ? 'google.com' : 'youtube.com',
        title: `${word} ${i} - Cerca`,
        search: { engine, query: `${word} ${i}` },
        category: 'studio',
      });
    } else {
      const domain = pick(SITES);
      s = session(id, at, sec, {
        device,
        url: `https://${domain}/${word}/${i}`,
        domain,
        title: `Articolo ${i}`,
        category: pick(CATEGORIES),
      });
    }
    if (device === 'phone' && rand() < 0.2) {
      s.timePrecision = 'day';
      s.estimated = true;
    }
    sessions.push(s);
  }
  return sessions;
}

/**
 * A second, deliberately naive implementation of the filters, written apart from the
 * module, to cross-check the expected counts below.
 */
function oracle(sessions, f, now) {
  const today = new Date(now);
  const day = (offset) => localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime());
  const ranges = { oggi: [0, 0], ieri: [-1, -1], '7giorni': [-6, 0], '30giorni': [-29, 0] };
  const [from, to] = f.period ? ranges[f.period].map(day) : [f.from, f.to];
  return sessions.filter((s) => {
    if (f.text) {
      const fields = `${s.title}|${s.url}|${s.domain}|${s.yt ? s.yt.channel : ''}|${s.search ? s.search.query : ''}`.toLowerCase();
      for (const w of f.text.toLowerCase().split(' ').filter((x) => x !== '')) if (!fields.includes(w)) return false;
    }
    if (from && s.day < from) return false;
    if (to && s.day > to) return false;
    if (f.device && s.device !== f.device) return false;
    if (f.type) {
      const type = s.search ? 'ricerca' : s.yt ? (s.yt.isShort ? 'short' : 'video') : 'pagina';
      if (type !== f.type) return false;
    }
    if (f.category && s.category !== f.category) return false;
    if (f.site && !(s.domain === f.site || s.domain.endsWith('.' + f.site))) return false;
    if (f.channel && !(s.yt && s.yt.channel.toLowerCase() === f.channel.toLowerCase())) return false;
    if (f.hourFrom != null || f.hourTo != null) {
      if (s.timePrecision === 'day') return false;
      const h = new Date(s.start).getHours();
      const a = f.hourFrom ?? 0;
      const b = f.hourTo ?? 24;
      if (a < b ? !(h >= a && h < b) : !(h >= a || h < b)) return false;
    }
    if (f.minDurationSec != null && s.durationSec < f.minDurationSec) return false;
    return true;
  });
}

const NOW = new Date(2026, 10, 30, 18, 0).getTime();

/** Each combination with the exact number of the 2,000 sessions it must select. */
const COMBINATIONS = [
  { name: 'no filter', filters: {}, expected: 2000 },
  { name: 'text, case-insensitive', filters: { text: 'PYTHON' }, expected: 406 },
  { name: 'text with two words', filters: { text: 'musica 1' }, expected: 219 },
  { name: '7 days, phone', filters: { period: '7giorni', device: 'phone' }, expected: 73 },
  { name: 'ieri', filters: { period: 'ieri' }, expected: 52 },
  { name: 'custom range, type video', filters: { from: '2026-10-10', to: '2026-10-20', type: 'video' }, expected: 72 },
  { name: 'type short, channel (any case)', filters: { type: 'short', channel: 'musica lofi' }, expected: 28 },
  { name: 'searches in 30 days', filters: { type: 'ricerca', period: '30giorni' }, expected: 100 },
  { name: 'site with subdomains, category', filters: { site: 'example.it', category: 'notizie' }, expected: 69 },
  { name: 'hour range 9-12, at least 10 min', filters: { hourFrom: 9, hourTo: 12, minDurationSec: 600 }, expected: 156 },
  { name: 'hour range past midnight, pc pages', filters: { hourFrom: 22, hourTo: 2, device: 'pc', type: 'pagina' }, expected: 142 },
  {
    name: 'everything at once',
    filters: { text: 'video', period: '30giorni', device: 'pc', type: 'video', category: 'intrattenimento', site: 'youtube.com', channel: 'Canale Scienza', hourFrom: 8, hourTo: 23, minDurationSec: 60 },
    expected: 15,
  },
];

const SESSIONS = generateSessions();

test('the generator makes 2,000 sessions, the same on every run', () => {
  assert.equal(SESSIONS.length, 2000);
  assert.deepEqual(generateSessions(), SESSIONS);
  assert.equal(new Set(ids(SESSIONS)).size, 2000);
});

for (const { name, filters, expected } of COMBINATIONS) {
  test(`filterSessions on 2,000 sessions: ${name} gives exactly ${expected}, in under 300 ms`, () => {
    const t0 = performance.now();
    const result = filterSessions(SESSIONS, filters, { now: NOW });
    const elapsed = performance.now() - t0;
    assert.equal(result.length, expected);
    assert.deepEqual(ids(result), ids(oracle(SESSIONS, { ...defaultFilters(), ...filters }, NOW)));
    assert.ok(elapsed < 300, `took ${elapsed.toFixed(1)} ms`);
  });
}

// --- filters, one rule at a time ------------------------------------------------------

test('sessionType tells pages, videos, Shorts and searches apart', () => {
  assert.equal(sessionType(session('p', [2026, 10, 29, 9, 0], 60)), 'pagina');
  assert.equal(sessionType(video('v', [2026, 10, 29, 9, 0], 60, 'C')), 'video');
  const short = video('sh', [2026, 10, 29, 9, 0], 30, 'C');
  short.yt.isShort = true;
  assert.equal(sessionType(short), 'short');
  assert.equal(sessionType(session('q', [2026, 10, 29, 9, 0], 20, { search: { engine: 'google', query: 'treno' } })), 'ricerca');
});

test('text matches title, URL, domain, channel and search query, case-insensitive', () => {
  const list = [
    session('title', [2026, 10, 29, 9, 0], 60, { title: 'Ricetta della CARBONARA' }),
    session('url', [2026, 10, 29, 9, 0], 60, { url: 'https://cibo.test/carbonara-vera' }),
    session('domain', [2026, 10, 29, 9, 0], 60, { domain: 'carbonara.test' }),
    video('channel', [2026, 10, 29, 9, 0], 60, 'Carbonara TV'),
    session('query', [2026, 10, 29, 9, 0], 60, { search: { engine: 'google', query: 'carbonara senza panna' } }),
    session('none', [2026, 10, 29, 9, 0], 60, { title: 'Amatriciana' }),
  ];
  assert.deepEqual(ids(filterSessions(list, { text: 'carBONara' })), ['title', 'url', 'domain', 'channel', 'query']);
  assert.deepEqual(ids(filterSessions(list, { text: '  carbonara   panna ' })), ['query']);
  assert.deepEqual(ids(filterSessions(list, { text: '   ' })), ids(list));
});

test('the device filter "sconosciuto" keeps the sessions of an unknown device (PLAN.md M9.4)', () => {
  const list = [
    session('pc', [2026, 10, 29, 9, 0], 60),
    session('phone', [2026, 10, 29, 9, 0], 60, { device: 'phone' }),
    session('takeout', [2026, 10, 29, 9, 0], 60, { device: 'unknown', source: 'takeout', estimated: true }),
  ];
  assert.deepEqual(ids(filterSessions(list, { device: 'unknown' })), ['takeout']);
  assert.deepEqual(ids(filterSessions(list, { device: 'phone' })), ['phone']);
});

test('periods are local days counted back from now, the custom range is inclusive', () => {
  const now = new Date(2026, 10, 30, 0, 30).getTime();
  assert.deepEqual(resolveDateRange({ period: 'oggi' }, now), { from: '2026-11-30', to: '2026-11-30' });
  assert.deepEqual(resolveDateRange({ period: 'ieri' }, now), { from: '2026-11-29', to: '2026-11-29' });
  assert.deepEqual(resolveDateRange({ period: '7giorni' }, now), { from: '2026-11-24', to: '2026-11-30' });
  assert.deepEqual(resolveDateRange({ period: '30giorni' }, now), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(resolveDateRange({ period: null, from: '2026-01-01', to: null }, now), { from: '2026-01-01', to: null });
  const list = [
    session('d23', [2026, 10, 23, 23, 59], 60),
    session('d24', [2026, 10, 24, 0, 0], 60),
    session('d29', [2026, 10, 29, 23, 59], 60),
    session('d30', [2026, 10, 30, 0, 10], 60),
  ];
  assert.deepEqual(ids(filterSessions(list, { period: 'oggi' }, { now })), ['d30']);
  assert.deepEqual(ids(filterSessions(list, { period: 'ieri' }, { now })), ['d29']);
  assert.deepEqual(ids(filterSessions(list, { period: '7giorni' }, { now })), ['d24', 'd29', 'd30']);
  assert.deepEqual(ids(filterSessions(list, { from: '2026-11-24', to: '2026-11-29' }, { now })), ['d24', 'd29']);
  assert.deepEqual(ids(filterSessions(list, { to: '2026-11-23' }, { now })), ['d23']);
  // A period wins over a stale custom range.
  assert.deepEqual(ids(filterSessions(list, { period: 'oggi', from: '2026-11-23', to: '2026-11-23' }, { now })), ['d30']);
});

test('device, type, category, site (subdomains included) and channel filters', () => {
  const short = video('short', [2026, 10, 29, 9, 0], 30, 'Musica Lofi', { device: 'phone' });
  short.yt.isShort = true;
  const list = [
    session('page', [2026, 10, 29, 9, 0], 60, { domain: 'example.it', category: 'notizie' }),
    session('sub', [2026, 10, 29, 9, 0], 60, { domain: 'news.example.it', category: 'notizie' }),
    session('other', [2026, 10, 29, 9, 0], 60, { domain: 'notexample.it', category: 'studio' }),
    video('video', [2026, 10, 29, 9, 0], 60, 'Canale Scienza'),
    short,
  ];
  assert.deepEqual(ids(filterSessions(list, { device: 'phone' })), ['short']);
  assert.deepEqual(ids(filterSessions(list, { type: 'video' })), ['video']);
  assert.deepEqual(ids(filterSessions(list, { type: 'short' })), ['short']);
  assert.deepEqual(ids(filterSessions(list, { type: 'pagina' })), ['page', 'sub', 'other']);
  assert.deepEqual(ids(filterSessions(list, { category: 'notizie' })), ['page', 'sub']);
  assert.deepEqual(ids(filterSessions(list, { site: 'example.it' })), ['page', 'sub']);
  assert.deepEqual(ids(filterSessions(list, { site: 'www.Example.it' })), ['page', 'sub']);
  assert.deepEqual(ids(filterSessions(list, { channel: 'MUSICA lofi' })), ['short']);
});

test('hour range uses the local start hour, wraps past midnight, skips day-only sessions', () => {
  const list = [
    session('h08', [2026, 10, 29, 8, 59], 60),
    session('h09', [2026, 10, 29, 9, 0], 60),
    session('h11', [2026, 10, 29, 11, 59], 60),
    session('h12', [2026, 10, 29, 12, 0], 60),
    session('h23', [2026, 10, 29, 23, 30], 60),
    session('h01', [2026, 10, 29, 1, 0], 60),
    session('day', [2026, 10, 29, 10, 0], 60, { timePrecision: 'day', device: 'phone' }),
  ];
  assert.deepEqual(ids(filterSessions(list, { hourFrom: 9, hourTo: 12 })), ['h09', 'h11']);
  assert.deepEqual(ids(filterSessions(list, { hourFrom: 22, hourTo: 2 })), ['h23', 'h01']);
  assert.deepEqual(ids(filterSessions(list, { hourFrom: 12 })), ['h12', 'h23']);
  assert.deepEqual(ids(filterSessions(list, { hourTo: 9 })), ['h08', 'h01']);
  assert.deepEqual(ids(filterSessions(list, { hourFrom: 0, hourTo: 24 })), ['h08', 'h09', 'h11', 'h12', 'h23', 'h01']);
});

test('minimum duration keeps sessions at least that long', () => {
  const list = [session('a', [2026, 10, 29, 9, 0], 59), session('b', [2026, 10, 29, 9, 5], 60), session('c', [2026, 10, 29, 9, 9], 0)];
  assert.deepEqual(ids(filterSessions(list, { minDurationSec: 60 })), ['b']);
  assert.deepEqual(ids(filterSessions(list, { minDurationSec: 0 })), ['a', 'b', 'c']);
});

test('filterSessions returns a new array and leaves the input alone', () => {
  const list = [session('a', [2026, 10, 29, 9, 0], 60)];
  const result = filterSessions(list, {});
  assert.notEqual(result, list);
  assert.deepEqual(result, list);
});

// --- totals and groups ----------------------------------------------------------------

test('totals count overlapping time on one device once, on different devices twice', () => {
  const page = session('page', [2026, 10, 29, 9, 0], 600);
  const bgVideo = video('bg', [2026, 10, 29, 9, 5], 600, 'C', { mode: 'background_audio' });
  const phone = session('phone', [2026, 10, 29, 9, 0], 300, { device: 'phone' });
  assert.deepEqual(totalsOf([page, bgVideo]), { totalSec: 900, count: 2 });
  assert.deepEqual(totalsOf([page, bgVideo, phone]), { totalSec: 1200, count: 3 });
  assert.deepEqual(totalsOf([]), { totalSec: 0, count: 0 });
});

test('groupSessions by site, channel, day and category, longest group first', () => {
  const list = [
    session('a', [2026, 10, 28, 9, 0], 100, { domain: 'a.test', category: 'studio' }),
    session('b', [2026, 10, 29, 9, 0], 300, { domain: 'b.test', category: 'lavoro' }),
    session('c', [2026, 10, 29, 10, 0], 50, { domain: 'a.test', category: 'studio' }),
    video('v', [2026, 10, 29, 11, 0], 120, 'Canale'),
  ];
  const summary = (groups) => groups.map((g) => [g.key, g.totalSec, g.count, ids(g.sessions)]);
  assert.deepEqual(summary(groupSessions(list, 'sito')), [
    ['b.test', 300, 1, ['b']],
    ['a.test', 150, 2, ['a', 'c']],
    ['youtube.com', 120, 1, ['v']],
  ]);
  assert.deepEqual(summary(groupSessions(list, 'canale')), [
    ['', 450, 3, ['a', 'b', 'c']],
    ['Canale', 120, 1, ['v']],
  ]);
  assert.deepEqual(summary(groupSessions(list, 'giorno')), [
    ['2026-11-29', 470, 3, ['b', 'c', 'v']],
    ['2026-11-28', 100, 1, ['a']],
  ]);
  assert.deepEqual(summary(groupSessions(list, 'categoria')), [
    ['lavoro', 300, 1, ['b']],
    ['studio', 150, 2, ['a', 'c']],
    ['intrattenimento', 120, 1, ['v']],
  ]);
  assert.deepEqual(summary(groupSessions(list, 'nessuno')), [['', 570, 4, ['a', 'b', 'c', 'v']]]);
  assert.deepEqual(groupSessions([], 'nessuno'), []);
  assert.throws(() => groupSessions(list, 'mese'));
});

test('groups of equal time are ordered by key', () => {
  const list = [
    session('z', [2026, 10, 29, 9, 0], 60, { domain: 'z.test' }),
    session('a', [2026, 10, 29, 10, 0], 60, { domain: 'a.test' }),
  ];
  assert.deepEqual(groupSessions(list, 'sito').map((g) => g.key), ['a.test', 'z.test']);
});

// --- sorting --------------------------------------------------------------------------

test('sortSessions by date, duration and name, in both directions, without touching the input', () => {
  const list = [
    session('2', [2026, 10, 29, 9, 0], 300, { title: 'banana' }),
    session('1', [2026, 10, 29, 11, 0], 100, { title: 'Ananas' }),
    session('3', [2026, 10, 29, 10, 0], 200, { title: 'ciliegia' }),
  ];
  const before = ids(list);
  assert.deepEqual(ids(sortSessions(list, 'data', 'desc')), ['1', '3', '2']);
  assert.deepEqual(ids(sortSessions(list, 'data', 'asc')), ['2', '3', '1']);
  assert.deepEqual(ids(sortSessions(list, 'durata', 'desc')), ['2', '3', '1']);
  assert.deepEqual(ids(sortSessions(list, 'durata', 'asc')), ['1', '3', '2']);
  assert.deepEqual(ids(sortSessions(list, 'nome', 'asc')), ['1', '2', '3']);
  assert.deepEqual(ids(sortSessions(list, 'nome', 'desc')), ['3', '2', '1']);
  assert.deepEqual(ids(sortSessions(list)), ['1', '3', '2']);
  assert.deepEqual(ids(list), before);
  assert.throws(() => sortSessions(list, 'colore'));
});

test('sortSessions breaks ties by newest start, then id, whatever the input order', () => {
  const a = session('a', [2026, 10, 29, 9, 0], 60, { title: 'Uguale' });
  const b = session('b', [2026, 10, 29, 10, 0], 60, { title: 'uguale' });
  const c = session('c', [2026, 10, 29, 10, 0], 60, { title: 'UGUALE' });
  for (const input of [[a, b, c], [c, b, a], [b, a, c]]) {
    assert.deepEqual(ids(sortSessions(input, 'durata', 'asc')), ['b', 'c', 'a']);
    assert.deepEqual(ids(sortSessions(input, 'nome', 'desc')), ['b', 'c', 'a']);
  }
});

test('sortSessions also sorts groups: by latest start, total time or key', () => {
  const groups = groupSessions(
    [
      session('a', [2026, 10, 29, 9, 0], 500, { domain: 'beta.test' }),
      session('b', [2026, 10, 29, 12, 0], 100, { domain: 'alfa.test' }),
      session('c', [2026, 10, 29, 8, 0], 300, { domain: 'gamma.test' }),
      session('d', [2026, 10, 29, 7, 0], 100, { domain: 'alfa.test' }),
    ],
    'sito',
  );
  assert.deepEqual(sortSessions(groups, 'data', 'desc').map((g) => g.key), ['alfa.test', 'beta.test', 'gamma.test']);
  assert.deepEqual(sortSessions(groups, 'durata', 'asc').map((g) => g.key), ['alfa.test', 'gamma.test', 'beta.test']);
  assert.deepEqual(sortSessions(groups, 'nome', 'desc').map((g) => g.key), ['gamma.test', 'beta.test', 'alfa.test']);
});

// --- URL hash -------------------------------------------------------------------------

test('filtersFromHash(filtersToHash(f)) deep-equals f', () => {
  const samples = [
    defaultFilters(),
    { ...defaultFilters(), text: 'carbonara' },
    {
      text: 'Città & caffè: 100% "vero" #1 + più?',
      period: null,
      from: '2026-11-01',
      to: '2026-11-29',
      device: 'phone',
      type: 'short',
      category: 'intrattenimento',
      site: 'news.example.it',
      channel: 'Canale Scienza / Lab',
      hourFrom: 0,
      hourTo: 24,
      minDurationSec: 0,
    },
    { ...defaultFilters(), period: '7giorni', type: 'ricerca', hourFrom: 22, hourTo: 2, minDurationSec: 90 },
  ];
  for (const f of samples) {
    const hash = filtersToHash(f);
    assert.deepEqual(filtersFromHash(hash), f, hash);
    assert.deepEqual(filtersFromHash(`#${hash}`), f, hash);
  }
});

test('filtersToHash writes only the filters that are set, under esplora', () => {
  assert.equal(filtersToHash(defaultFilters()), 'esplora');
  assert.equal(filtersToHash({ ...defaultFilters(), text: 'treno', type: 'video' }), 'esplora?q=treno&tipo=video');
});

test('filtersFromHash reads a hand-written hash and drops values that are not valid', () => {
  assert.deepEqual(filtersFromHash('#esplora?q=gatti'), { ...defaultFilters(), text: 'gatti' });
  assert.deepEqual(
    filtersFromHash('esplora?tipo=podcast&periodo=sempre&dal=ieri&dispositivo=tablet&dalle=25&alle=8&durata=-5&q='),
    { ...defaultFilters(), hourTo: 8 },
  );
  assert.deepEqual(filtersFromHash('#oggi'), defaultFilters());
  assert.deepEqual(filtersFromHash('#youtube?q=gatti'), defaultFilters());
  assert.deepEqual(filtersFromHash(''), defaultFilters());
  assert.deepEqual(filtersFromHash(undefined), defaultFilters());
});
