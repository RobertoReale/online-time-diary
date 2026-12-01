// dashboard/takeout-model.js (PLAN.md task M9.4; spec A2): what the section "Importa dati
// passati" of "Impostazioni" shows, from the synthetic Takeout fixtures and fixed states.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  HTML_EXPORT_MESSAGE,
  MAX_TAKEOUT_FILE_BYTES,
  SKIP_REASON_LABELS,
  TAKEOUT_PART_SIZE,
  YT_ACTIVITY_MESSAGE,
  backfillView,
  eventParts,
  eventsRange,
  fileRow,
  importableEvents,
  isReadableName,
  isTooLarge,
  rangeText,
  skippedTotal,
  takeoutProgressView,
  takeoutResultView,
  tooLargeRow,
  unreadRow,
} from '../dashboard/takeout-model.js';
import { SKIP_REASONS } from '../background/takeout-import.js';
import { parseYtWatch, parseChromeHistory } from '../shared/takeout.js';

const fixtureText = (name) => readFileSync(new URL(`./fixtures/takeout/${name}`, import.meta.url), 'utf8');

/** Local time, built with a local Date constructor (PLAN.md section 1). */
function at(year, monthIndex, date, hours = 12) {
  return new Date(year, monthIndex, date, hours).getTime();
}

test('the limit is 300 MB, checked before reading', () => {
  assert.equal(MAX_TAKEOUT_FILE_BYTES, 300 * 1024 * 1024);
  assert.equal(isTooLarge(MAX_TAKEOUT_FILE_BYTES), false);
  assert.equal(isTooLarge(MAX_TAKEOUT_FILE_BYTES + 1), true);
  const row = tooLargeRow('Takeout/YouTube/cronologia/enorme.json', 400 * 1024 * 1024);
  assert.equal(row.kind, 'too-large');
  assert.equal(row.recognised, false);
  assert.equal(row.records, null);
  assert.deepEqual(row.events, []);
  assert.equal(row.message, 'File troppo grande (400 MB): il limite è 300 MB, quindi non viene letto.');
});

test('fileRow: a recognised file has its kind, its number of events and its dates', () => {
  const text = fixtureText('watch-history.json');
  const row = fileRow('Takeout/YouTube/history/watch-history.json', text);
  const events = parseYtWatch(JSON.parse(text));
  assert.equal(row.kind, 'yt-watch');
  assert.equal(row.kindLabel, 'Video guardati su YouTube');
  assert.equal(row.recognised, true);
  assert.equal(row.records, events.length);
  assert.deepEqual(row.events, events);
  assert.equal(row.from, Math.min(...events.map((e) => e.time)));
  assert.equal(row.to, Math.max(...events.map((e) => e.time)));
  assert.equal(row.range, rangeText(row.from, row.to));
  assert.equal(row.message, '');

  const history = fileRow('BrowserHistory.json', fixtureText('BrowserHistory.json'));
  assert.equal(history.kindLabel, 'Cronologia di Chrome');
  assert.equal(history.records, parseChromeHistory(JSON.parse(fixtureText('BrowserHistory.json'))).length);
});

test('fileRow: an unknown file is "non riconosciuto", an HTML export gets the message', () => {
  const unknown = fileRow('altro.json', '{"qualcosa": true}');
  assert.equal(unknown.kindLabel, 'non riconosciuto');
  assert.equal(unknown.recognised, false);
  assert.equal(unknown.records, null);
  assert.equal(unknown.range, '');

  const html = fileRow('Takeout/YouTube/cronologia/cronologia-visualizzazioni.html', '<!DOCTYPE html><html><body></body></html>');
  assert.equal(html.kind, 'html');
  assert.equal(html.message, HTML_EXPORT_MESSAGE);
  assert.equal(HTML_EXPORT_MESSAGE, "File in formato HTML: rifai l'esportazione scegliendo il formato JSON");
  assert.deepEqual(html.events, []);

  // The index page of every Takeout archive is not an HTML export.
  const index = fileRow('Takeout/archive_browser.html', '<!DOCTYPE html><html></html>');
  assert.equal(index.kindLabel, 'non riconosciuto');
  assert.equal(index.message, '');

  assert.equal(unreadRow('Takeout/YouTube/iscrizioni.csv').kindLabel, 'non riconosciuto');
});

test('fileRow: the YouTube activity log is listed with its reason and nothing to import (M9.5)', () => {
  const record = (title, titleUrl, second) => ({
    header: 'YouTube',
    title,
    titleUrl,
    time: new Date(2026, 10, 20, 10, 0, second).toISOString(),
  });
  const log = [
    ...[0, 1, 2, 3].map((i) => record(`Watched Invented ${i}`, `https://www.youtube.com/watch?v=vid0000000${i}`, i)),
    ...[0, 1, 2].map((i) => record(`Liked Invented ${i}`, `https://www.youtube.com/watch?v=vid0000000${i}`, 10 + i)),
    record('Searched for invented', 'https://www.youtube.com/results?search_query=invented', 20),
  ];
  const row = fileRow('Takeout/Le mie attività/YouTube/Le mie attività.json', JSON.stringify(log));
  assert.equal(row.kind, 'yt-activity');
  assert.equal(row.kindLabel, 'Attività YouTube (Le mie attività)');
  assert.equal(row.recognised, false);
  assert.equal(row.records, null);
  assert.equal(row.message, YT_ACTIVITY_MESSAGE);
  assert.match(YT_ACTIVITY_MESSAGE, /^Non importato: /);
  assert.deepEqual(importableEvents([row]), []);
});

test('isReadableName: JSON and HTML by extension, any case', () => {
  assert.deepEqual(
    ['a.json', 'B.JSON', 'c.html', 'd.htm', 'e.csv', 'f.jpg', 'json', ''].map(isReadableName),
    [true, true, true, true, false, false, false, false],
  );
});

test('rangeText and eventsRange: local dates, one day said once', () => {
  assert.equal(rangeText(at(2026, 10, 27), at(2026, 10, 29)), 'dal 27/11/2026 al 29/11/2026');
  assert.equal(rangeText(at(2026, 10, 27, 0), at(2026, 10, 27, 23)), 'il 27/11/2026');
  assert.equal(rangeText(null, null), '');
  assert.deepEqual(eventsRange([{ time: 5 }, { time: 2 }, { time: 9 }, { time: 'x' }]), { from: 2, to: 9 });
  assert.deepEqual(eventsRange([]), { from: null, to: null });
});

test('importableEvents: the events of the recognised files only, in order', () => {
  const rows = [
    fileRow('watch-history.json', fixtureText('watch-history.json')),
    fileRow('x.html', '<html></html>'),
    fileRow('MyActivity.json', fixtureText('MyActivity.json')),
    tooLargeRow('big.json', MAX_TAKEOUT_FILE_BYTES + 1),
  ];
  assert.deepEqual(importableEvents(rows), [...rows[0].events, ...rows[2].events]);
  assert.deepEqual(importableEvents([]), []);
});

test('eventParts: every event once, in order, in parts no larger than the size', () => {
  const events = Array.from({ length: 45 }, (_, i) => ({ i }));
  const parts = eventParts(events, 20);
  assert.deepEqual(parts.map((p) => p.length), [20, 20, 5]);
  assert.deepEqual(parts.flat(), events);
  assert.deepEqual(eventParts([], 20), []);
  assert.equal(eventParts(Array.from({ length: TAKEOUT_PART_SIZE + 1 }, () => ({}))).length, 2);
});

test('takeoutProgressView: a bar with a measure while writing, without one while planning', () => {
  assert.deepEqual(takeoutProgressView({ state: 'planning', done: 0, total: 0 }), {
    value: null,
    max: 1,
    text: 'Confronto con i dati già registrati…',
  });
  assert.deepEqual(takeoutProgressView({ state: 'writing', done: 1000, total: 2500 }), {
    value: 1000,
    max: 2500,
    text: 'Scrittura delle sessioni: 1000 di 2500',
  });
  assert.equal(takeoutProgressView({ state: 'summaries', done: 3, total: 10 }).text, 'Aggiornamento dei riepiloghi: 3 di 10 giorni');
  assert.equal(takeoutProgressView({ state: 'sending', done: 1, total: 2 }).text, 'Invio dei dati al service worker: parte 1 di 2');
  assert.deepEqual(takeoutProgressView({ state: 'done' }), { value: 1, max: 1, text: 'Importazione completata.' });
});

test('takeoutResultView: the counts added, updated and skipped, the reasons and the period', () => {
  const result = {
    state: 'done',
    added: 7,
    updated: 1,
    skipped: { invalid: 0, duplicate: 4, imported: 0, recorded: 2, live: 0, covered: 0, filtered: 1 },
    oldest: at(2026, 10, 27),
    newest: at(2026, 10, 29),
  };
  assert.deepEqual(takeoutResultView(result), {
    added: 7,
    updated: 1,
    skipped: 7,
    lines: [
      'Aggiunte: 7 · aggiornate: 1 · saltate: 7',
      'Saltate: 4 ripetuti nei file scelti, 2 già registrati, 1 esclusi dalle impostazioni della privacy.',
      'Periodo coperto: dal 27/11/2026 al 29/11/2026.',
    ],
  });
  assert.deepEqual(takeoutResultView({ added: 0, updated: 0, skipped: { imported: 3 }, oldest: null, newest: null }).lines, [
    'Aggiunte: 0 · aggiornate: 0 · saltate: 3',
    'Saltate: 3 già importati.',
    'Nessuna sessione nuova o aggiornata.',
  ]);
  assert.equal(skippedTotal(undefined), 0);
});

test('every skip reason of the import has an Italian label', () => {
  assert.deepEqual(Object.keys(SKIP_REASON_LABELS).sort(), [...SKIP_REASONS].sort());
});

test('backfillView: never run, running, failed and done', () => {
  assert.deepEqual(backfillView(undefined), { running: false, lines: ['Non ancora importata.'] });
  assert.deepEqual(backfillView({ state: 'reading', done: 100, total: 900, oldest: null, newest: null }), {
    running: true,
    lines: ['Lettura della cronologia in corso: 100 di 900 indirizzi.'],
  });
  assert.equal(backfillView({ state: 'writing', done: 1000, total: 4200 }).lines[0], 'Scrittura in corso: 1000 di 4200 visite.');
  assert.deepEqual(backfillView({ state: 'done', done: 4200, total: 4200, oldest: at(2026, 8, 1), newest: at(2026, 10, 28) }), {
    running: false,
    lines: ['Periodo coperto: dal 1/9/2026 al 28/11/2026.', '4200 visite lette.'],
  });
  assert.deepEqual(backfillView({ state: 'done', done: 0, total: 0, oldest: null, newest: null }).lines, [
    "Nessuna visita prima dell'inizio della registrazione.",
    '0 visite lette.',
  ]);
  assert.equal(backfillView({ state: 'error', total: 3, oldest: null }).lines[0], "L'ultima importazione si è interrotta per un errore.");
});
