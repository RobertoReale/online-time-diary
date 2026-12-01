// What the section "Importa dati passati" of "Impostazioni" shows (spec A2, PLAN.md task
// M9.4): the state of this PC's history backfill (M9.1), the table of the Takeout files
// chosen (M9.2), the progress and the result of their import (M9.3). Pure: no chrome.*,
// indexedDB or document, so node --test can check it; dashboard.js reads the files, talks
// to the service worker and draws.

import { IMPORTED_KINDS, readTakeoutFile } from '../shared/takeout.js';

/** Files larger than this are refused without being read (PLAN.md task M9.4). */
export const MAX_TAKEOUT_FILE_BYTES = 300 * 1024 * 1024;

/**
 * How many events one message to the service worker carries. A message has a size limit
 * (64 MiB in Chrome), and a whole watch history can pass it, so the events travel in parts.
 */
export const TAKEOUT_PART_SIZE = 20_000;

/** Shown for an HTML file, verbatim from PLAN.md task M9.4. */
export const HTML_EXPORT_MESSAGE = "File in formato HTML: rifai l'esportazione scegliendo il formato JSON";

/**
 * Shown for the YouTube activity log ("Le mie attività" → YouTube), which is not imported
 * (IGNORED_REASONS of shared/takeout.js).
 */
export const YT_ACTIVITY_MESSAGE =
  'Non importato: contiene anche "Mi piace", iscrizioni e condivisioni, che non si distinguono dai video guardati. ' +
  'I video guardati e le ricerche si importano dalla cronologia di YouTube (cartella "YouTube e YouTube Music").';

/**
 * The index page every Takeout archive holds next to the data, whatever format was chosen:
 * an HTML file that is not an HTML export, so it does not get HTML_EXPORT_MESSAGE.
 */
const ARCHIVE_INDEX_NAME = 'archive_browser.html';

/** The label of each kind of file, as the table shows it. */
export const TAKEOUT_KIND_LABELS = Object.freeze({
  'yt-watch': 'Video guardati su YouTube',
  'yt-search': 'Ricerche su YouTube',
  'google-search': 'Ricerche Google (Le mie attività)',
  'chrome-history': 'Cronologia di Chrome',
  'yt-activity': 'Attività YouTube (Le mie attività)',
  html: 'File HTML',
  'too-large': 'non letto',
  unknown: 'non riconosciuto',
});

/** Why an event was not imported, in plain Italian (SKIP_REASONS of takeout-import.js). */
export const SKIP_REASON_LABELS = Object.freeze({
  invalid: 'non validi',
  duplicate: 'ripetuti nei file scelti',
  imported: 'già importati',
  recorded: 'già registrati',
  live: "dopo l'inizio della registrazione",
  covered: 'già letti dalla cronologia di questo PC',
  filtered: 'esclusi dalle impostazioni della privacy',
});

/** "27/11/2026": the local date of `ms`. */
export function formatDate(ms) {
  const d = new Date(ms);
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

/** "dal 27/11/2026 al 29/11/2026", "il 27/11/2026", or '' without valid times. */
export function rangeText(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return '';
  const first = formatDate(from);
  const last = formatDate(to);
  return first === last ? `il ${first}` : `dal ${first} al ${last}`;
}

/** The oldest and newest `time` of `events`: `{ from, to }`, null when there is none. */
export function eventsRange(events) {
  let from = null;
  let to = null;
  // A loop, not Math.min(...times): a watch history can hold more times than a call has arguments.
  for (const event of events ?? []) {
    const time = event?.time;
    if (!Number.isFinite(time)) continue;
    if (from === null || time < from) from = time;
    if (to === null || time > to) to = time;
  }
  return { from, to };
}

/** "300 MB": a size in megabytes, rounded. */
function megabytes(bytes) {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** True when a file is too large to be read. */
export function isTooLarge(size) {
  return Number.isFinite(size) && size > MAX_TAKEOUT_FILE_BYTES;
}

/**
 * True when a file is worth reading: JSON or HTML by its extension. A Takeout folder also
 * holds pictures, CSV files and the like, which are listed but not read. Extensions are
 * not translated by Takeout, unlike the names.
 */
export function isReadableName(name) {
  return /\.(json|html?)$/i.test(String(name ?? ''));
}

function row(name, kind, events, message) {
  const { from, to } = eventsRange(events);
  const recognised = IMPORTED_KINDS.includes(kind);
  return {
    name,
    kind,
    kindLabel: TAKEOUT_KIND_LABELS[kind] ?? TAKEOUT_KIND_LABELS.unknown,
    recognised,
    records: recognised ? events.length : null,
    from,
    to,
    range: rangeText(from, to),
    message,
    events,
  };
}

/** The row of a file refused for its size, never read. */
export function tooLargeRow(name, size) {
  return row(name, 'too-large', [], `File troppo grande (${megabytes(size)}): il limite è 300 MB, quindi non viene letto.`);
}

/** The row of a file that is not read, by its name (isReadableName false). */
export function unreadRow(name) {
  return row(name, 'unknown', [], '');
}

/**
 * The row of a file read whole: `{ name, kind, kindLabel, recognised, records, from, to,
 * range, message, events }`. `records` is the number of events the file holds (null when
 * it is not recognised), `range` its dates in words, `message` what the owner should know.
 */
export function fileRow(name, text) {
  const { kind, events } = readTakeoutFile(text);
  if (kind === 'html') {
    if (String(name).split('/').pop().toLowerCase() === ARCHIVE_INDEX_NAME) return row(name, 'unknown', [], '');
    return row(name, 'html', [], HTML_EXPORT_MESSAGE);
  }
  if (kind === 'yt-activity') return row(name, kind, [], YT_ACTIVITY_MESSAGE);
  return row(name, kind, events, '');
}

/** The events of every recognised file, in the order of the rows. */
export function importableEvents(rows) {
  const events = [];
  for (const r of rows ?? []) {
    if (!r?.recognised) continue;
    for (const event of r.events) events.push(event);
  }
  return events;
}

/** `events` cut in parts of at most `size`, in order; none for no events. */
export function eventParts(events, size = TAKEOUT_PART_SIZE) {
  const parts = [];
  for (let i = 0; i < (events?.length ?? 0); i += size) parts.push(events.slice(i, i + size));
  return parts;
}

/** The sum of the skipped counts by reason. */
export function skippedTotal(skipped) {
  return Object.values(skipped ?? {}).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);
}

/**
 * The progress bar of an import from its `takeout-import-progress` state:
 * `{ value, max, text }`, `value` null while the bar has no measure yet (planning).
 */
export function takeoutProgressView(progress) {
  const done = Number.isFinite(progress?.done) ? progress.done : 0;
  const total = Number.isFinite(progress?.total) ? progress.total : 0;
  switch (progress?.state) {
    case 'sending':
      return { value: done, max: Math.max(total, 1), text: `Invio dei dati al service worker: parte ${done} di ${total}` };
    case 'planning':
      return { value: null, max: 1, text: 'Confronto con i dati già registrati…' };
    case 'writing':
      return { value: done, max: Math.max(total, 1), text: `Scrittura delle sessioni: ${done} di ${total}` };
    case 'summaries':
      return { value: done, max: Math.max(total, 1), text: `Aggiornamento dei riepiloghi: ${done} di ${total} giorni` };
    case 'done':
      return { value: 1, max: 1, text: 'Importazione completata.' };
    default:
      return { value: null, max: 1, text: 'Importazione in corso…' };
  }
}

/**
 * The result of an import (the final `meta.takeoutImport`) in words:
 * `{ added, updated, skipped, lines }`, the counts and the lines shown under the button.
 */
export function takeoutResultView(result) {
  const added = Number.isFinite(result?.added) ? result.added : 0;
  const updated = Number.isFinite(result?.updated) ? result.updated : 0;
  const skipped = skippedTotal(result?.skipped);
  const lines = [`Aggiunte: ${added} · aggiornate: ${updated} · saltate: ${skipped}`];
  const reasons = Object.entries(result?.skipped ?? {})
    .filter(([, n]) => Number.isFinite(n) && n > 0)
    .map(([reason, n]) => `${n} ${SKIP_REASON_LABELS[reason] ?? reason}`);
  if (reasons.length > 0) lines.push(`Saltate: ${reasons.join(', ')}.`);
  const range = rangeText(result?.oldest, result?.newest);
  lines.push(range ? `Periodo coperto: ${range}.` : 'Nessuna sessione nuova o aggiornata.');
  return { added, updated, skipped, lines };
}

/**
 * The state of this PC's history backfill (PLAN.md task M9.1) from `meta.backfill`
 * (`{ state, done, total, oldest, newest }`): `{ running, lines }`.
 */
export function backfillView(backfill) {
  if (!backfill || typeof backfill !== 'object') {
    return { running: false, lines: ['Non ancora importata.'] };
  }
  const done = Number.isFinite(backfill.done) ? backfill.done : 0;
  const total = Number.isFinite(backfill.total) ? backfill.total : 0;
  const range = rangeText(backfill.oldest, backfill.newest);
  const period = range ? `Periodo coperto: ${range}.` : "Nessuna visita prima dell'inizio della registrazione.";
  switch (backfill.state) {
    case 'reading':
      return { running: true, lines: [`Lettura della cronologia in corso: ${done} di ${total} indirizzi.`] };
    case 'writing':
      return { running: true, lines: [`Scrittura in corso: ${done} di ${total} visite.`] };
    case 'error':
      return { running: false, lines: ["L'ultima importazione si è interrotta per un errore.", period] };
    default:
      return { running: false, lines: [period, total === 1 ? '1 visita letta.' : `${total} visite lette.`] };
  }
}
