import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OPTIONS,
  arrangeResults,
  bulkCategoryOverrides,
  exploreHash,
  exportFileName,
  formatDay,
  groupLabel,
  loadBounds,
  parseExploreHash,
  resultRow,
  sessionHref,
  sessionsToCsv,
  sessionsToJson,
  sessionsToLlmText,
  describeFilters,
} from '../dashboard/explore-model.js';
import { LLM_CONTEXT_LINES } from '../background/journal.js';
import { defaultFilters } from '../shared/explore.js';
import { classify } from '../background/classifier.js';

function makeSession(id, startParts, minutes, fields = {}) {
  const start = new Date(...startParts).getTime();
  const end = start + minutes * 60_000;
  const d = new Date(start);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return {
    id,
    start,
    end,
    durationSec: minutes * 60,
    day,
    device: 'pc',
    source: 'tab',
    url: `https://${id}.test/page`,
    domain: `${id}.test`,
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'non classificato',
    categorySource: 'default',
    yt: null,
    ...fields,
  };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else field += c;
  }
  assert.equal(field, '', 'the CSV ends with a line break');
  return rows;
}

test('parseExploreHash reads filters and view options, falling back to the defaults', () => {
  const state = parseExploreHash('#esplora?q=corso&tipo=video&raggruppa=canale&ordina=durata&verso=asc');
  assert.deepEqual(state, {
    filters: { ...defaultFilters(), text: 'corso', type: 'video' },
    groupBy: 'canale',
    sortBy: 'durata',
    sortDir: 'asc',
  });
  assert.deepEqual(parseExploreHash('#esplora?raggruppa=colore&ordina=x&verso=su'), {
    filters: defaultFilters(),
    ...DEFAULT_OPTIONS,
  });
  assert.deepEqual(parseExploreHash('#oggi?raggruppa=sito'), { filters: defaultFilters(), ...DEFAULT_OPTIONS });
  assert.deepEqual(parseExploreHash('esplora'), { filters: defaultFilters(), ...DEFAULT_OPTIONS });
});

test('exploreHash leaves default view options out and round-trips through parseExploreHash', () => {
  assert.equal(exploreHash({ filters: defaultFilters(), ...DEFAULT_OPTIONS }), 'esplora');
  assert.equal(exploreHash({ filters: { ...defaultFilters(), text: 'àè & ?' }, ...DEFAULT_OPTIONS }), 'esplora?q=%C3%A0%C3%A8+%26+%3F');
  assert.equal(exploreHash({ filters: defaultFilters(), groupBy: 'giorno', sortBy: 'data', sortDir: 'desc' }), 'esplora?raggruppa=giorno');
  const states = [
    { filters: defaultFilters(), ...DEFAULT_OPTIONS },
    {
      filters: { ...defaultFilters(), text: 'lezione', period: '7giorni', site: 'example.com', minDurationSec: 120 },
      groupBy: 'sito',
      sortBy: 'nome',
      sortDir: 'asc',
    },
    {
      filters: { ...defaultFilters(), from: '2026-11-01', to: '2026-11-15', hourFrom: 22, hourTo: 2, device: 'phone' },
      groupBy: 'nessuno',
      sortBy: 'durata',
      sortDir: 'desc',
    },
  ];
  for (const state of states) assert.deepEqual(parseExploreHash(`#${exploreHash(state)}`), state);
});

test('loadBounds turns the date range into an interval of start times, open ends unbounded', () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  assert.deepEqual(loadBounds(defaultFilters(), now), { lo: -Infinity, hi: Infinity });
  assert.deepEqual(loadBounds({ ...defaultFilters(), period: 'ieri' }, now), {
    lo: new Date(2026, 10, 29).getTime(),
    hi: new Date(2026, 10, 30).getTime(),
  });
  assert.deepEqual(loadBounds({ ...defaultFilters(), period: '7giorni' }, now), {
    lo: new Date(2026, 10, 24).getTime(),
    hi: new Date(2026, 11, 1).getTime(),
  });
  assert.deepEqual(loadBounds({ ...defaultFilters(), from: '2026-11-10' }, now), {
    lo: new Date(2026, 10, 10).getTime(),
    hi: Infinity,
  });
  assert.deepEqual(loadBounds({ ...defaultFilters(), to: '2026-11-10' }, now), {
    lo: -Infinity,
    hi: new Date(2026, 10, 11).getTime(),
  });
});

test('arrangeResults sorts groups and the sessions inside them, and lists every session in that order', () => {
  const sessions = [
    makeSession('a1', [2026, 10, 30, 9, 0], 10, { domain: 'a.test' }),
    makeSession('b1', [2026, 10, 30, 10, 0], 30, { domain: 'b.test' }),
    makeSession('a2', [2026, 10, 30, 11, 0], 5, { domain: 'a.test' }),
  ];
  const plain = arrangeResults(sessions, { groupBy: 'nessuno', sortBy: 'data', sortDir: 'desc' });
  assert.equal(plain.groups.length, 1);
  assert.deepEqual(plain.sessions.map((s) => s.id), ['a2', 'b1', 'a1']);

  const bySite = arrangeResults(sessions, { groupBy: 'sito', sortBy: 'durata', sortDir: 'desc' });
  assert.deepEqual(bySite.groups.map((g) => [g.key, g.totalSec, g.count]), [
    ['b.test', 1800, 1],
    ['a.test', 900, 2],
  ]);
  assert.deepEqual(bySite.sessions.map((s) => s.id), ['b1', 'a1', 'a2']);

  const byNameAsc = arrangeResults(sessions, { groupBy: 'sito', sortBy: 'nome', sortDir: 'asc' });
  assert.deepEqual(byNameAsc.groups.map((g) => g.key), ['a.test', 'b.test']);

  assert.deepEqual(arrangeResults([], { groupBy: 'nessuno' }), { groups: [], sessions: [] });
});

test('groupLabel names the group of sessions without the field', () => {
  assert.equal(groupLabel('sito', 'a.test'), 'a.test');
  assert.equal(groupLabel('canale', ''), '(senza canale)');
  assert.equal(groupLabel('categoria', ''), 'non classificato');
});

test('sessionHref opens only http(s) pages', () => {
  assert.equal(sessionHref({ url: 'https://a.test/x' }), 'https://a.test/x');
  assert.equal(sessionHref({ url: 'http://a.test/' }), 'http://a.test/');
  assert.equal(sessionHref({ url: 'javascript:alert(1)' }), null);
  assert.equal(sessionHref({ url: 'chrome://settings' }), null);
  assert.equal(sessionHref({}), null);
});

test('resultRow describes a session for the table', () => {
  const video = makeSession('v', [2026, 10, 29, 21, 5], 12, {
    url: 'https://www.youtube.com/watch?v=abc',
    domain: 'youtube.com',
    title: 'Un video',
    device: 'phone',
    category: 'studio',
    yt: { videoId: 'abc', channel: 'Canale', isShort: false },
    mode: 'background_audio',
  });
  assert.deepEqual(resultRow(video), {
    id: 'v',
    day: '29/11/2026',
    time: '21:05–21:17',
    durationSec: 720,
    device: 'Telefono',
    type: 'Video',
    category: 'studio',
    title: 'Un video',
    where: 'Canale',
    href: 'https://www.youtube.com/watch?v=abc',
    background: true,
    estimated: false,
  });
  const dayOnly = resultRow(makeSession('d', [2026, 10, 29, 0, 0], 3, { timePrecision: 'day', title: '', device: 'x' }));
  assert.equal(dayOnly.time, '');
  assert.equal(dayOnly.title, 'd.test');
  assert.equal(dayOnly.device, 'Sconosciuto');
  assert.equal(formatDay('2026-01-05'), '05/01/2026');
});

test('sessionsToCsv writes one header row and one row per session, quoting and defusing text', () => {
  const sessions = [
    makeSession('s1', [2026, 10, 29, 9, 3, 7], 2, { title: 'Titolo, con "virgolette"\ne a capo' }),
    makeSession('s2', [2026, 10, 29, 10, 0], 1, {
      title: '=HYPERLINK("x")',
      search: { engine: 'google', query: 'ricetta' },
      estimated: true,
    }),
  ];
  const csv = sessionsToCsv(sessions);
  const rows = parseCsv(csv);
  assert.equal(rows.length, 3);
  const header = rows[0];
  assert.deepEqual(header, [
    'giorno', 'inizio', 'fine', 'durata_sec', 'dispositivo', 'tipo', 'categoria', 'sito', 'titolo', 'url',
    'canale', 'ricerca', 'in_sottofondo', 'stimata', 'id',
  ]);
  const record = (row) => Object.fromEntries(header.map((name, i) => [name, row[i]]));
  const first = record(rows[1]);
  assert.equal(first.titolo, 'Titolo, con "virgolette"\ne a capo');
  assert.equal(first.inizio, '2026-11-29 09:03:07');
  assert.equal(first.fine, '2026-11-29 09:05:07');
  assert.equal(first.durata_sec, '120');
  assert.equal(first.dispositivo, 'PC');
  assert.equal(first.tipo, 'pagina');
  const second = record(rows[2]);
  assert.equal(second.titolo, `'=HYPERLINK("x")`);
  assert.equal(second.tipo, 'ricerca');
  assert.equal(second.ricerca, 'ricetta');
  assert.equal(second.stimata, 'sì');
  assert.equal(second.id, 's2');
  assert.equal(sessionsToCsv([]), `${header.join(',')}\r\n`);
});

test('sessionsToJson holds the filters, the totals and the stored sessions', () => {
  const sessions = [makeSession('s1', [2026, 10, 29, 9, 0], 2)];
  const state = { filters: { ...defaultFilters(), text: 'x' }, ...DEFAULT_OPTIONS };
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  const parsed = JSON.parse(sessionsToJson(sessions, { state, totals: { totalSec: 120, count: 1 }, now }));
  assert.equal(parsed.exportedAt, new Date(now).toISOString());
  assert.deepEqual(parsed.filters, state.filters);
  assert.equal(parsed.groupBy, 'nessuno');
  assert.deepEqual(parsed.totals, { totalSec: 120, count: 1 });
  assert.deepEqual(parsed.sessions, sessions);
});

test('exportFileName carries the local date and time', () => {
  assert.equal(exportFileName('csv', new Date(2026, 10, 30, 9, 7).getTime()), 'diario-esplora-2026-11-30-0907.csv');
});

test('bulkCategoryOverrides gives one URL override per page, which the classifier applies to exactly those pages', () => {
  const results = [
    makeSession('p1', [2026, 10, 29, 9, 0], 2, { url: 'https://site.test/a?utm_source=x', domain: 'site.test' }),
    makeSession('p2', [2026, 10, 29, 10, 0], 2, { url: 'https://site.test/a', domain: 'site.test' }),
    makeSession('v1', [2026, 10, 29, 11, 0], 2, {
      url: 'https://www.youtube.com/watch?v=abc&t=10',
      domain: 'youtube.com',
      yt: { videoId: 'abc', channel: 'C', isShort: false },
    }),
    makeSession('nourl', [2026, 10, 29, 12, 0], 2, { url: '' }),
  ];
  const { overrides, skipped } = bulkCategoryOverrides(results, 'studio');
  assert.equal(skipped, 1);
  assert.deepEqual(overrides, [
    { key: 'url:https://site.test/a', category: 'studio' },
    { key: 'url:https://www.youtube.com/watch?v=abc', category: 'studio' },
  ]);
  for (const s of results.slice(0, 3)) assert.deepEqual(classify(s, [], overrides), { category: 'studio', categorySource: 'override' });
  const sameSiteOtherPage = makeSession('p3', [2026, 10, 29, 13, 0], 2, { url: 'https://site.test/b', domain: 'site.test' });
  assert.notEqual(classify(sameSiteOtherPage, [], overrides).category, 'studio');
  const otherVideo = makeSession('v2', [2026, 10, 29, 14, 0], 2, {
    url: 'https://www.youtube.com/watch?v=zzz',
    domain: 'youtube.com',
    yt: { videoId: 'zzz', channel: 'C', isShort: false },
  });
  assert.notEqual(classify(otherVideo, [], overrides).category, 'studio');
});

test('describeFilters puts the active filters in words', () => {
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  assert.equal(describeFilters(defaultFilters(), now), 'tutte le date');
  assert.equal(
    describeFilters(
      {
        ...defaultFilters(),
        period: 'ieri',
        text: 'python',
        device: 'phone',
        type: 'video',
        category: 'studio',
        site: 'example.com',
        channel: 'Canale',
        hourFrom: 22,
        hourTo: 2,
        minDurationSec: 120,
      },
      now,
    ),
    'giorno 2026-11-29 · testo "python" · dispositivo Telefono · tipo video · categoria studio · sito example.com · canale Canale · ore 22–2 · durata minima 2 min',
  );
  assert.equal(describeFilters({ ...defaultFilters(), from: '2026-11-01', to: '2026-11-29', minDurationSec: 30 }, now), 'dal 2026-11-01 al 2026-11-29 · durata minima 30 s');
  assert.equal(describeFilters({ ...defaultFilters(), device: 'unknown' }, now), 'tutte le date · dispositivo Sconosciuto');
});

test('sessionsToLlmText: context, filters, totals, then every result by day in time order', () => {
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  // Out of order on purpose: the text is in time order whatever the view's sort.
  const sessions = [
    makeSession('b', [2026, 10, 29, 10, 0], 30, { category: 'studio', domain: 'b.test' }),
    makeSession('a', [2026, 10, 28, 9, 0], 2, { category: 'lavoro', domain: 'a.test' }),
    makeSession('c', [2026, 10, 29, 9, 15], 5, { category: 'studio', domain: 'c.test', title: '' }),
  ];
  const state = { filters: { ...defaultFilters(), period: '7giorni' } };
  const text = sessionsToLlmText(sessions, { state, totals: { totalSec: 37 * 60, count: 3 }, now });
  assert.equal(
    text,
    [
      ...LLM_CONTEXT_LINES,
      '',
      '# Risultati di una ricerca in Esplora',
      'Filtri: dal 2026-11-24 al 2026-11-30',
      'Trovati: 3 elementi, 37 min in totale',
      '',
      '## 2026-11-28 (sabato)',
      '- 09:00–09:02 · PC · lavoro · a.test — "Pagina a" (2 min)',
      '',
      '## 2026-11-29 (domenica)',
      '- 09:15–09:20 · PC · studio · c.test (5 min)',
      '- 10:00–10:30 · PC · studio · b.test — "Pagina b" (30 min)',
      '',
    ].join('\n'),
  );
  const empty = sessionsToLlmText([], { state, totals: { totalSec: 0, count: 0 }, now });
  assert.match(empty, /Trovati: 0 elementi, 0 min in totale\n\nNessuna sessione corrisponde ai filtri\.\n$/);
});
