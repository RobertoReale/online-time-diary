// background/backup.js (spec B7, "Backup"): the file's format, the merge by primary key and
// the 7-day reminder. Pure functions; the round trip through the real database is
// tests/e2e/backup.spec.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_REMINDER_BADGE,
  BACKUP_REMINDER_DAYS,
  IMPORT_SKIPPED_META_KEYS,
  LAST_BACKUP_META_KEY,
  backupFileName,
  backupReminder,
  backupReminderText,
  buildBackup,
  importDoneText,
  lastBackupText,
  parseBackup,
  rowsToAdd,
} from '../background/backup.js';
import { RECLASSIFY_META_KEY } from '../background/classifier.js';

const at = (...parts) => new Date(...parts).getTime();

const KEY_PATHS = { sessions: 'id', summaries: 'day', rules: 'id', meta: 'key' };

test('the constants the plan and spec name', () => {
  assert.equal(LAST_BACKUP_META_KEY, 'lastBackupAt');
  assert.equal(BACKUP_REMINDER_DAYS, 7);
  assert.equal(BACKUP_REMINDER_BADGE, '!');
  assert.deepEqual([...IMPORT_SKIPPED_META_KEYS], ['paused', RECLASSIFY_META_KEY]);
});

test('buildBackup carries the format, its version, the time and every table given', () => {
  const tables = { sessions: [{ id: 'a' }], meta: [] };
  const backup = buildBackup(tables, { now: 1234, schemaVersion: 1 });
  assert.deepEqual(backup, {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt: 1234,
    schemaVersion: 1,
    tables,
  });
  assert.equal(BACKUP_FORMAT_VERSION, 1);
});

test('backupFileName uses the local day of the export', () => {
  assert.equal(backupFileName(at(2026, 10, 30, 23, 59)), 'diario-attivita-backup-2026-11-30.json');
  assert.equal(backupFileName(at(2026, 11, 1, 0, 0)), 'diario-attivita-backup-2026-12-01.json');
});

test('parseBackup reads back what buildBackup wrote, table by table', () => {
  const tables = {
    sessions: [{ id: 's1', day: '2026-11-29' }, { id: 's2', day: '2026-11-30' }],
    summaries: [{ day: '2026-11-29', totalSec: 60 }],
    rules: [{ id: 3, type: 'domain' }],
    meta: [{ key: 'retentionMonths', value: 12 }],
  };
  const parsed = parseBackup(JSON.stringify(buildBackup(tables, { now: 99, schemaVersion: 1 })), KEY_PATHS);
  assert.deepEqual(parsed, { tables, exportedAt: 99, invalid: 0 });
});

test('parseBackup: a table missing from the file is empty; one the database lacks is ignored', () => {
  const text = JSON.stringify({ format: BACKUP_FORMAT, formatVersion: 1, exportedAt: 1, tables: { sessions: [{ id: 'x' }], other: [{ id: 1 }] } });
  const parsed = parseBackup(text, KEY_PATHS);
  assert.deepEqual(parsed.tables, { sessions: [{ id: 'x' }], summaries: [], rules: [], meta: [] });
});

test('parseBackup drops and counts rows without a valid key', () => {
  const text = JSON.stringify({
    format: BACKUP_FORMAT,
    formatVersion: 1,
    tables: {
      sessions: [{ id: 'ok' }, { id: null }, {}, 'text', null, [1], { id: { nested: true } }, { id: 7 }],
    },
  });
  const parsed = parseBackup(text, KEY_PATHS);
  assert.deepEqual(parsed.tables.sessions, [{ id: 'ok' }, { id: 7 }]);
  assert.equal(parsed.invalid, 6);
  assert.equal(parsed.exportedAt, null);
});

test('parseBackup refuses what is not a backup, or one from a newer version, in Italian', () => {
  const notBackup = 'Il file scelto non è un backup di Diario Attività.';
  assert.equal(parseBackup('{ not json', KEY_PATHS).error, `${notBackup} (Non è un file JSON valido.)`);
  assert.equal(parseBackup('[]', KEY_PATHS).error, notBackup);
  assert.equal(parseBackup('null', KEY_PATHS).error, notBackup);
  assert.equal(parseBackup(JSON.stringify({ format: 'altro', formatVersion: 1, tables: {} }), KEY_PATHS).error, notBackup);
  assert.equal(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, tables: {} }), KEY_PATHS).error, notBackup);
  assert.equal(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, formatVersion: 0, tables: {} }), KEY_PATHS).error, notBackup);
  assert.equal(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, formatVersion: 1 }), KEY_PATHS).error, notBackup);
  assert.equal(parseBackup(JSON.stringify({ format: BACKUP_FORMAT, formatVersion: 1, tables: [] }), KEY_PATHS).error, notBackup);
  assert.equal(
    parseBackup(JSON.stringify({ format: BACKUP_FORMAT, formatVersion: 1, tables: { sessions: {} } }), KEY_PATHS).error,
    notBackup,
  );
  assert.equal(
    parseBackup(JSON.stringify({ format: BACKUP_FORMAT, formatVersion: 2, tables: {} }), KEY_PATHS).error,
    "Il backup è stato creato da una versione più recente di Diario Attività: aggiorna l'estensione e riprova.",
  );
});

test('rowsToAdd keeps only the rows whose key is not stored, each key once', () => {
  const rows = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { id: 'c', v: 1 }, { id: 'c', v: 2 }];
  assert.deepEqual(rowsToAdd('sessions', rows, 'id', new Set(['b'])), [{ id: 'a', v: 1 }, { id: 'c', v: 1 }]);
  // Everything stored: a second import adds nothing.
  assert.deepEqual(rowsToAdd('sessions', rows, 'id', new Set(['a', 'b', 'c'])), []);
  // Numeric keys (the rules' ++id) compare as numbers.
  assert.deepEqual(rowsToAdd('rules', [{ id: 1 }, { id: 2 }], 'id', new Set([1])), [{ id: 2 }]);
});

test('rowsToAdd never imports the pause or an unfinished reclassification', () => {
  const meta = [
    { key: 'paused', value: { until: null } },
    { key: RECLASSIFY_META_KEY, value: { lastId: 'x' } },
    { key: 'retentionMonths', value: 6 },
    { key: LAST_BACKUP_META_KEY, value: 5 },
  ];
  assert.deepEqual(rowsToAdd('meta', meta, 'key', new Set()), [
    { key: 'retentionMonths', value: 6 },
    { key: LAST_BACKUP_META_KEY, value: 5 },
  ]);
  // Only in meta: a session may have any id.
  assert.deepEqual(rowsToAdd('sessions', [{ id: 'paused' }], 'id', new Set()), [{ id: 'paused' }]);
});

test('importDoneText counts the new sessions, the other new rows and those already present', () => {
  assert.equal(
    importDoneText({ added: { sessions: 3, summaries: 2, meta: 1 }, present: { sessions: 0, summaries: 0 } }),
    'Importazione completata: 3 sessioni nuove e 3 altri dati nuovi.',
  );
  assert.equal(
    importDoneText({ added: { sessions: 1, summaries: 1 }, present: { sessions: 1 } }),
    'Importazione completata: 1 sessione nuova e 1 altro dato nuovo; 1 dato era già presente.',
  );
  assert.equal(
    importDoneText({ added: { sessions: 0, rules: 2 }, present: { sessions: 4, rules: 1 } }),
    'Importazione completata: 0 sessioni nuove e 2 altri dati nuovi; 5 dati erano già presenti.',
  );
  assert.equal(
    importDoneText({ added: { sessions: 0, meta: 0 }, present: { sessions: 4 } }),
    'Nessun dato nuovo: il contenuto del backup era già tutto presente.',
  );
});

test('backupReminder is due 7 days after the last backup, not a moment before', () => {
  const last = at(2026, 10, 20, 10, 0);
  const now = at(2026, 10, 27, 10, 0);
  assert.deepEqual(backupReminder({ lastBackupAt: last, oldestSessionAt: at(2026, 0, 1) }, now), { due: true, days: 7 });
  assert.deepEqual(backupReminder({ lastBackupAt: last }, now - 1), { due: false, days: 6 });
  assert.deepEqual(backupReminder({ lastBackupAt: last }, last), { due: false, days: 0 });
  assert.deepEqual(backupReminder({ lastBackupAt: last }, at(2026, 11, 1, 9, 0)), { due: true, days: 10 });
});

test('backupReminder before the first backup counts from the oldest session; with nothing recorded it is never due', () => {
  const oldest = at(2026, 10, 1, 8, 0);
  assert.deepEqual(backupReminder({ lastBackupAt: undefined, oldestSessionAt: oldest }, at(2026, 10, 5)), { due: false, days: 3 });
  assert.deepEqual(backupReminder({ lastBackupAt: undefined, oldestSessionAt: oldest }, at(2026, 10, 8, 8, 0)), { due: true, days: 7 });
  assert.deepEqual(backupReminder({ lastBackupAt: null, oldestSessionAt: undefined }, at(2027, 0, 1)), { due: false, days: null });
  // The last backup counts, not the oldest session.
  assert.equal(backupReminder({ lastBackupAt: at(2026, 10, 7), oldestSessionAt: oldest }, at(2026, 10, 8, 8, 0)).due, false);
});

test('backupReminderText: the dashboard line, null when not due', () => {
  const now = at(2026, 10, 30, 12, 0);
  assert.equal(backupReminderText({ lastBackupAt: at(2026, 10, 28) }, now), null);
  assert.equal(backupReminderText({ oldestSessionAt: at(2026, 10, 29) }, now), null);
  assert.equal(backupReminderText({}, now), null);
  assert.equal(backupReminderText({ lastBackupAt: at(2026, 10, 21, 12, 0) }, now), "L'ultimo backup dei dati è di 9 giorni fa.");
  assert.equal(backupReminderText({ oldestSessionAt: at(2026, 9, 1) }, now), 'Non hai ancora fatto un backup dei dati.');
});

test('lastBackupText: day and 24-hour time of the last backup', () => {
  assert.equal(lastBackupText(undefined), 'Nessun backup fatto finora.');
  assert.equal(lastBackupText(at(2026, 10, 30, 9, 5)), 'Ultimo backup: 30/11/2026 alle 09:05.');
  assert.equal(lastBackupText(at(2026, 0, 2, 21, 40)), 'Ultimo backup: 2/1/2026 alle 21:40.');
});
