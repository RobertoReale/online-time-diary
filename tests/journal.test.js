import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LLM_CONTEXT_LINES,
  buildJournal,
  concatJournals,
  dayWithWeekday,
  formatDuration,
  formatHours,
  journalDaysToBuild,
  journalIsComplete,
  journalRecord,
  llmText,
  MERGE_GAP_MS,
  MIN_BLOCK_MS,
  nextJournalBuildTime,
  previousDay,
  sessionLine,
} from '../background/journal.js';
import { computeDaySummary } from '../background/summary.js';

const DAY = '2026-11-29';

/** Local time on 29 November 2026 (unit tests use local Date constructors, PLAN.md 1). */
function at(hours, minutes, seconds = 0) {
  return new Date(2026, 10, 29, hours, minutes, seconds).getTime();
}

/** A PC tab session of DAY from `start` to `end`. */
function session(id, start, end, fields = {}) {
  return {
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: DAY,
    device: 'pc',
    source: 'tab',
    url: `https://${fields.domain ?? 'example.com'}/`,
    domain: 'example.com',
    title: '',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'studio',
    categorySource: 'rule',
    yt: null,
    search: null,
    ...fields,
  };
}

/**
 * The fixed day of the done-when test. Ids sort opposite to the start times and the list
 * is out of order, so nothing passes by relying on the input order.
 */
function fixedDay() {
  return [
    // A phone video read from the YouTube account: no measured duration, approximate time.
    session('a01', at(13, 20), at(13, 30), {
      device: 'phone',
      source: 'yt_account',
      url: 'https://www.youtube.com/watch?v=phoneVid01',
      domain: 'youtube.com',
      title: 'Ricetta della pasta\nfatta in casa',
      timePrecision: 'approx',
      estimated: true,
      category: 'intrattenimento',
      yt: {
        videoId: 'phoneVid01',
        channel: 'Cucina Facile',
        channelUrl: null,
        isShort: false,
        videoDurationSec: 900,
        watchedSec: null,
        maxPositionSec: null,
      },
    }),
    // A PC video with watched and total minutes.
    session('a02', at(10, 41), at(11, 5), {
      source: 'youtube',
      url: 'https://www.youtube.com/watch?v=pcVideo001',
      domain: 'youtube.com',
      title: 'Introduzione a IndexedDB',
      category: 'sviluppo e tecnologia',
      yt: {
        videoId: 'pcVideo001',
        channel: 'Canale Web',
        channelUrl: '/@canaleweb',
        isShort: false,
        videoDurationSec: 1440,
        watchedSec: 1320,
        maxPositionSec: 1430,
      },
    }),
    // docs.python.org again, 3 minutes after the block before: a new block.
    session('a03', at(10, 33), at(10, 40), { domain: 'docs.python.org' }),
    session('a04', at(10, 6, 30), at(10, 30), { domain: 'docs.python.org' }),
    // A 30-second search: kept, whatever its length.
    session('a05', at(10, 6), at(10, 6, 30), {
      url: 'https://www.google.com/search?q=come+funziona+indexeddb',
      domain: 'google.com',
      title: 'come funziona indexeddb - Cerca con Google',
      search: { engine: 'google', query: 'come funziona indexeddb' },
    }),
    // 40 seconds on a site: a block under a minute, left out.
    session('a06', at(10, 5), at(10, 5, 40), { domain: 'stackoverflow.com' }),
    // Two github.com sessions 1 minute apart: one block 09:12–10:05.
    session('a07', at(9, 41), at(10, 5), { domain: 'github.com', category: 'lavoro' }),
    session('a08', at(9, 12), at(9, 40), { domain: 'github.com', category: 'lavoro' }),
    // A phone page from Chrome sync: exact start, estimated duration.
    session('a09', at(21, 15), at(21, 40), {
      device: 'phone',
      source: 'chrome_sync',
      domain: 'instagram.com',
      estimated: true,
      category: 'social',
    }),
  ];
}

test('buildJournal: the fixed day matches tests/fixtures/journal-expected.md character for character', () => {
  const sessions = fixedDay();
  const expected = readFileSync(new URL('./fixtures/journal-expected.md', import.meta.url), 'utf8');
  const actual = buildJournal(DAY, sessions, computeDaySummary(DAY, sessions));
  assert.equal(actual, expected);
});

test('buildJournal: without a summary it computes one from the sessions', () => {
  const sessions = fixedDay();
  assert.equal(buildJournal(DAY, sessions), buildJournal(DAY, sessions, computeDaySummary(DAY, sessions)));
});

test('buildJournal: sessions of other days are ignored', () => {
  const sessions = fixedDay();
  const other = session('z99', at(23, 0) + 3600_000, at(23, 0) + 7200_000, { day: '2026-11-30', domain: 'altro.it' });
  const journal = buildJournal(DAY, [...sessions, other], computeDaySummary(DAY, sessions));
  assert.equal(journal, buildJournal(DAY, sessions, computeDaySummary(DAY, sessions)));
});

test('buildJournal: the 2-minute merge gap and the 1-minute block limit are strict', () => {
  assert.equal(MERGE_GAP_MS, 120_000);
  assert.equal(MIN_BLOCK_MS, 60_000);
  const justApart = [
    session('b1', at(9, 0), at(9, 10), { domain: 'a.it' }),
    session('b2', at(9, 12), at(9, 20), { domain: 'a.it' }),
  ];
  const timeline = buildJournal(DAY, justApart).split('## Timeline\n')[1].split('\n\n')[0];
  assert.equal(timeline, '- 09:00–09:10 · PC · studio · a.it (10 min)\n- 09:12–09:20 · PC · studio · a.it (8 min)');

  const oneMinute = [session('c1', at(9, 0), at(9, 1), { domain: 'b.it' })];
  assert.match(buildJournal(DAY, oneMinute), /- 09:00–09:01 · PC · studio · b\.it \(1 min\)/);
});

test('buildJournal: sessions of another device do not merge into a block', () => {
  const sessions = [
    session('d1', at(9, 0), at(9, 10), { domain: 'a.it' }),
    session('d2', at(9, 10, 30), at(9, 20), { domain: 'a.it', device: 'phone', estimated: true }),
  ];
  const timeline = buildJournal(DAY, sessions).split('## Timeline\n')[1].split('\n\n')[0];
  assert.equal(
    timeline,
    '- 09:00–09:10 · PC · studio · a.it (10 min)\n- ~09:10–09:20 · telefono · studio · a.it (10 min, stimato)',
  );
});

test('buildJournal: a session of an unknown device says "dispositivo sconosciuto" (PLAN.md M9.4)', () => {
  const sessions = [
    session('u1', at(9, 0), at(9, 10), { domain: 'a.it' }),
    session('u2', at(20, 0), at(20, 30), { domain: 'b.it', device: 'unknown', source: 'takeout', estimated: true }),
    session('u3', at(21, 0), at(21, 0, 1), { device: 'unknown', source: 'takeout', search: { engine: 'google', query: 'teiere' } }),
  ];
  const journal = buildJournal(DAY, sessions);
  const timeline = journal.split('## Timeline\n')[1].split('\n\n')[0];
  assert.equal(
    timeline,
    '- 09:00–09:10 · PC · studio · a.it (10 min)\n- ~20:00–20:30 · dispositivo sconosciuto · studio · b.it (30 min, stimato)\n- 21:00 · dispositivo sconosciuto · studio · ricerca: "teiere"',
  );
  assert.match(journal, /Totale online: .* · PC 0 h 10 · dispositivo sconosciuto ~0 h 30 \(stimato\)/);
  assert.match(journal, /"teiere" \(21:00, dispositivo sconosciuto\)/);
  assert.equal(
    sessionLine(sessions[1]),
    '~20:00–20:30 · dispositivo sconosciuto · studio · b.it (30 min, stimato)',
  );
});

test('buildJournal: a video known only to its day is marked and listed last', () => {
  const sessions = [
    session('e1', at(12, 0), at(12, 0, 30), {
      device: 'phone',
      source: 'yt_account',
      domain: 'youtube.com',
      title: 'Uno Short',
      timePrecision: 'day',
      estimated: true,
      category: 'intrattenimento',
      yt: { videoId: 'short00001', channel: null, isShort: true, videoDurationSec: null, watchedSec: null },
    }),
    session('e2', at(15, 0), at(15, 30), { domain: 'a.it' }),
  ];
  const journal = buildJournal(DAY, sessions);
  const timeline = journal.split('## Timeline\n')[1].split('\n\n')[0];
  assert.equal(
    timeline,
    '- 15:00–15:30 · PC · studio · a.it (30 min)\n' +
      '- ora non nota · telefono · YouTube Shorts · "Uno Short" (durata non misurata)',
  );
  assert.match(journal, /^YouTube: 1 video \(1 Short\), 1 min guardati \(di cui ~1 min stimati\)$/m);
  assert.match(journal, /^Totale online: 31 min · PC 0 h 30 · telefono ~0 h 01 \(stimato\)$/m);
});

test('buildJournal: a background video says so, a short video counts seconds', () => {
  const sessions = [
    session('f1', at(8, 0), at(8, 30), {
      source: 'youtube',
      domain: 'youtube.com',
      title: 'Musica',
      mode: 'background_audio',
      category: 'musica e podcast',
      yt: { videoId: 'bgVideo001', channel: 'Radio', isShort: false, videoDurationSec: 3600, watchedSec: 1800 },
    }),
    session('f2', at(8, 40), at(8, 41), {
      source: 'youtube',
      domain: 'youtube.com',
      title: 'Breve',
      category: 'intrattenimento',
      yt: { videoId: 'shortPc001', channel: 'Canale', isShort: true, videoDurationSec: 45, watchedSec: 40 },
    }),
  ];
  const journal = buildJournal(DAY, sessions);
  assert.match(journal, /^- 08:00–08:30 · PC · YouTube · "Musica" — Radio · guardati 30 su 60 min · in sottofondo$/m);
  assert.match(journal, /^- 08:40–08:41 · PC · YouTube Shorts · "Breve" — Canale · guardati 40 su 45 s$/m);
  assert.match(journal, /^YouTube: 2 video \(1 Short\), 31 min guardati, 30 min in sottofondo$/m);
});

test('buildJournal: a searched query repeated within 2 minutes is listed once', () => {
  const search = (id, start, end) =>
    session(id, start, end, { domain: 'google.com', search: { engine: 'google', query: 'meteo roma' } });
  const sessions = [search('g1', at(9, 0), at(9, 0, 20)), search('g2', at(9, 1), at(9, 1, 10)), search('g3', at(9, 5), at(9, 5, 10))];
  const searches = buildJournal(DAY, sessions).split('## Ricerche\n')[1].split('\n\n')[0];
  assert.equal(searches, '- "meteo roma" (09:00)\n- "meteo roma" (09:05)');
});

test('buildJournal: an empty day still has every section', () => {
  assert.equal(
    buildJournal(DAY, []),
    [
      '# Diario 2026-11-29 (domenica)',
      'Totale online: 0 min',
      'Per categoria: nessuna',
      'YouTube: nessun video',
      '',
      '## Timeline',
      '- nessuna attività',
      '',
      '## Ricerche',
      '- nessuna',
      '',
      '## Note',
      '- Nessuna attività registrata',
      '',
    ].join('\n'),
  );
});

test('buildJournal: the heading names the weekday in Italian', () => {
  const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
  const names = days.map((day) => buildJournal(day, []).split('\n')[0]);
  assert.deepEqual(names, [
    '# Diario 2026-11-30 (lunedì)',
    '# Diario 2026-12-01 (martedì)',
    '# Diario 2026-12-02 (mercoledì)',
    '# Diario 2026-12-03 (giovedì)',
    '# Diario 2026-12-04 (venerdì)',
    '# Diario 2026-12-05 (sabato)',
    '# Diario 2026-12-06 (domenica)',
  ]);
});

test('formatDuration and formatHours follow the example: "N min", "X h YY"', () => {
  assert.equal(formatDuration(20 * 60), '20 min');
  assert.equal(formatDuration(88 * 60), '1 h 28');
  assert.equal(formatDuration(59 * 60 + 29), '59 min');
  assert.equal(formatDuration(59 * 60 + 30), '1 h 00');
  assert.equal(formatDuration(0), '0 min');
  assert.equal(formatHours(50 * 60), '0 h 50');
  assert.equal(formatHours(305 * 60), '5 h 05');
});

test('nextJournalBuildTime: the next local 00:05, never the present instant', () => {
  assert.equal(nextJournalBuildTime(at(10, 0)), new Date(2026, 10, 30, 0, 5).getTime());
  assert.equal(nextJournalBuildTime(at(0, 4, 59)), at(0, 5));
  assert.equal(nextJournalBuildTime(at(0, 5)), new Date(2026, 10, 30, 0, 5).getTime());
  assert.equal(nextJournalBuildTime(at(23, 59)), new Date(2026, 10, 30, 0, 5).getTime());
  // End of month and end of year.
  assert.equal(nextJournalBuildTime(new Date(2026, 11, 31, 12, 0).getTime()), new Date(2027, 0, 1, 0, 5).getTime());
});

test('previousDay: the local day before, across months and years', () => {
  assert.equal(previousDay(at(0, 5)), '2026-11-28');
  assert.equal(previousDay(new Date(2026, 11, 1, 0, 5).getTime()), '2026-11-30');
  assert.equal(previousDay(new Date(2027, 0, 1, 9, 0).getTime()), '2026-12-31');
});

test('journalIsComplete: only a journal built after its day ended holds the whole day', () => {
  const midnight = new Date(2026, 10, 30).getTime();
  assert.equal(journalIsComplete(undefined, DAY), false);
  assert.equal(journalIsComplete({ day: DAY, text: '# x\n', builtAt: midnight - 1 }, DAY), false);
  assert.equal(journalIsComplete({ day: DAY, text: '# x\n', builtAt: midnight }, DAY), true);
  assert.equal(journalIsComplete({ day: DAY, builtAt: midnight + 1 }, DAY), false);
});

test('journalDaysToBuild: past days with data and no complete journal, oldest first, today excluded', () => {
  const complete = { day: '2026-11-26', text: 'x', builtAt: new Date(2026, 10, 27, 0, 5).getTime() };
  const partial = { day: '2026-11-27', text: 'x', builtAt: new Date(2026, 10, 27, 15, 0).getTime() };
  const days = ['2026-11-29', '2026-11-30', '2026-11-26', '2026-11-27', '2026-11-25', '2026-11-29'];
  assert.deepEqual(journalDaysToBuild(days, [partial, complete], '2026-11-30'), ['2026-11-25', '2026-11-27', '2026-11-29']);
  assert.deepEqual(journalDaysToBuild([], [], '2026-11-30'), []);
});

test('journalRecord: the day, its journal and when it was built', () => {
  const sessions = [session('r1', at(9, 0), at(9, 30), { domain: 'a.it' })];
  const record = journalRecord(DAY, sessions, undefined, 42);
  assert.deepEqual(record, { day: DAY, text: buildJournal(DAY, sessions), builtAt: 42 });
});

test('llmText: two lines of context in Italian, a blank line, then the journals one after the other', () => {
  const texts = ['# Diario 2026-11-28 (sabato)\nA\n', '# Diario 2026-11-29 (domenica)\nB\n'];
  assert.equal(LLM_CONTEXT_LINES.length, 2);
  assert.match(LLM_CONTEXT_LINES[0], /mia attività online/);
  assert.match(LLM_CONTEXT_LINES[1], /stimat/);
  assert.equal(concatJournals(texts), '# Diario 2026-11-28 (sabato)\nA\n\n# Diario 2026-11-29 (domenica)\nB\n');
  assert.equal(llmText(texts), `${LLM_CONTEXT_LINES[0]}\n${LLM_CONTEXT_LINES[1]}\n\n${concatJournals(texts)}`);
});

test('dayWithWeekday: the day as the heading writes it', () => {
  assert.equal(dayWithWeekday('2026-11-30'), '2026-11-30 (lunedì)');
});

test('sessionLine: one session, nothing merged or dropped, estimates marked', () => {
  assert.equal(
    sessionLine(session('l1', at(9, 0), at(9, 0, 20), { domain: 'a.it', title: 'Pagina\nA' })),
    '09:00–09:00 · PC · studio · a.it — "Pagina A" (20 s)',
  );
  assert.equal(
    sessionLine(
      session('l2', at(21, 15), at(21, 40), {
        device: 'phone',
        source: 'chrome_sync',
        domain: 'instagram.com',
        timePrecision: 'approx',
        estimated: true,
        category: 'social',
      }),
    ),
    '~21:15–21:40 · telefono · social · instagram.com (25 min, stimato)',
  );
  assert.equal(
    sessionLine(session('l3', at(10, 6), at(10, 6, 10), { search: { engine: 'google', query: 'come funziona indexeddb' } })),
    '10:06 · PC · studio · ricerca: "come funziona indexeddb"',
  );
  assert.equal(
    sessionLine(
      session('l4', at(10, 41), at(11, 5), {
        domain: 'youtube.com',
        title: 'Un video',
        yt: { videoId: 'vid0000001', channel: 'Canale', isShort: false, videoDurationSec: 24 * 60, watchedSec: 22 * 60 },
      }),
    ),
    '10:41–11:05 · PC · YouTube · "Un video" — Canale · guardati 22 su 24 min',
  );
});

test('buildJournal: a video opened again within 2 minutes is one line that says how many times', () => {
  const visit = (id, start, end, videoId, title) =>
    session(id, start, end, {
      source: 'backfill',
      domain: 'youtube.com',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title,
      estimated: true,
      category: 'intrattenimento',
      yt: { videoId, channel: null, isShort: false, videoDurationSec: null, watchedSec: null },
    });
  const sessions = [
    visit('a1', at(1, 2), at(1, 2, 20), 'romaVideo01', 'La fine di Roma'),
    visit('a2', at(1, 2, 20), at(1, 3), 'romaVideo01', 'La fine di Roma'),
    visit('b1', at(1, 3), at(1, 3, 30), 'otherVideo1', 'Un altro video'),
    visit('a3', at(1, 3, 30), at(1, 4), 'romaVideo01', 'La fine di Roma'),
    visit('a4', at(1, 32), at(1, 33), 'romaVideo01', 'La fine di Roma'),
  ];
  const timeline = buildJournal(DAY, sessions).split('## Timeline\n')[1].split('\n\n')[0];
  assert.equal(
    timeline,
    '- 01:02 · PC · YouTube · "La fine di Roma" (durata non misurata, aperto 3 volte)\n' +
      '- 01:03 · PC · YouTube · "Un altro video" (durata non misurata)\n' +
      '- 01:32 · PC · YouTube · "La fine di Roma" (durata non misurata)',
  );
});
