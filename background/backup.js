// Backup (spec B7, "Backup"): the whole database exported to one JSON file, imported back by
// merging on each table's primary key (the sessions' `id`), and a reminder after 7 days
// without a backup. Pure: no chrome.*, indexedDB or document. The dashboard reads and
// writes the database and the file; the tracker shows the reminder on the icon.

import { RECLASSIFY_META_KEY } from './classifier.js';
import { localDay } from '../shared/utils.js';

/** What the file says it is, so that any other JSON file is refused. */
export const BACKUP_FORMAT = 'diario-attivita-backup';

/** Version of the file's layout. A file with a higher version comes from a newer extension. */
export const BACKUP_FORMAT_VERSION = 1;

/** The `meta` key of the time (ms) of the last export. */
export const LAST_BACKUP_META_KEY = 'lastBackupAt';

/** After this many days without a backup the icon and the dashboard remind the user. */
export const BACKUP_REMINDER_DAYS = 7;

/** The badge of the reminder. The pause badge "II" takes precedence over it. */
export const BACKUP_REMINDER_BADGE = '!';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `meta` rows that describe the running extension of the browser the backup was made in,
 * not data: a pause and an unfinished reclassification. They are exported like every row
 * but never imported, so that restoring a backup made during a pause does not pause.
 */
export const IMPORT_SKIPPED_META_KEYS = Object.freeze(['paused', RECLASSIFY_META_KEY]);

/**
 * The backup of `tables` (`{ name: rows }`, every table of the database), exported at `now`
 * from a database of `schemaVersion`.
 */
export function buildBackup(tables, { now, schemaVersion }) {
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt: now,
    schemaVersion,
    tables,
  };
}

/** Name of the file of a backup exported at `now`: `diario-attivita-backup-YYYY-MM-DD.json`. */
export function backupFileName(now) {
  return `diario-attivita-backup-${localDay(now)}.json`;
}

/** True for a value IndexedDB accepts as one of this database's keys. */
function isKey(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

const NOT_A_BACKUP = 'Il file scelto non è un backup di Diario Attività.';

/**
 * Reads the text of a backup file. `keyPaths` gives the primary key of every table of the
 * database (`{ sessions: 'id', summaries: 'day', ... }`); tables the file has and the
 * database does not are ignored, and rows that are not objects or lack a valid key are
 * dropped and counted. Resolves to `{ tables, exportedAt, invalid }`, with `tables`
 * holding every table of `keyPaths` (empty when the file has none), or `{ error }` with
 * the Italian message to show.
 */
export function parseBackup(text, keyPaths) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: `${NOT_A_BACKUP} (Non è un file JSON valido.)` };
  }
  if (!data || typeof data !== 'object' || data.format !== BACKUP_FORMAT) return { error: NOT_A_BACKUP };
  if (!Number.isInteger(data.formatVersion) || data.formatVersion < 1) return { error: NOT_A_BACKUP };
  if (data.formatVersion > BACKUP_FORMAT_VERSION) {
    return {
      error: 'Il backup è stato creato da una versione più recente di Diario Attività: aggiorna l\'estensione e riprova.',
    };
  }
  if (!data.tables || typeof data.tables !== 'object' || Array.isArray(data.tables)) return { error: NOT_A_BACKUP };
  const tables = {};
  let invalid = 0;
  for (const [name, keyPath] of Object.entries(keyPaths)) {
    const rows = data.tables[name] ?? [];
    if (!Array.isArray(rows)) return { error: NOT_A_BACKUP };
    tables[name] = rows.filter((row) => row && typeof row === 'object' && !Array.isArray(row) && isKey(row[keyPath]));
    invalid += rows.length - tables[name].length;
  }
  return { tables, exportedAt: Number.isFinite(data.exportedAt) ? data.exportedAt : null, invalid };
}

/**
 * The rows of a backup table to add to the stored one: those whose key (`row[keyPath]`) is
 * not stored yet (`storedKeys`, a Set), each key once (the first row wins). A stored row is
 * never replaced: merging by key, importing the same file twice adds nothing the second time.
 * For `meta`, the keys of IMPORT_SKIPPED_META_KEYS are left out.
 */
export function rowsToAdd(name, rows, keyPath, storedKeys) {
  const seen = new Set(storedKeys);
  const added = [];
  for (const row of rows) {
    const key = row[keyPath];
    if (seen.has(key)) continue;
    if (name === 'meta' && IMPORT_SKIPPED_META_KEYS.includes(key)) continue;
    seen.add(key);
    added.push(row);
  }
  return added;
}

/**
 * The status line after an import: `added` and `present` count rows by table name
 * (`present`: rows of the file already stored, so left as they were).
 */
export function importDoneText({ added, present }) {
  const total = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);
  const newRows = total(added);
  const already = total(present);
  if (newRows === 0) return 'Nessun dato nuovo: il contenuto del backup era già tutto presente.';
  const sessions = added.sessions ?? 0;
  const sessionText = sessions === 1 ? '1 sessione nuova' : `${sessions} sessioni nuove`;
  const others = newRows - sessions;
  const otherText = others === 1 ? '1 altro dato nuovo' : `${others} altri dati nuovi`;
  const presentText = already === 0 ? '' : already === 1 ? '; 1 dato era già presente' : `; ${already} dati erano già presenti`;
  return `Importazione completata: ${sessionText} e ${otherText}${presentText}.`;
}

/**
 * Whether the reminder is due at `now`, and since how many whole days there has been no
 * backup. The days count from the last backup (`lastBackupAt`) or, before the first one,
 * from the oldest recorded session (`oldestSessionAt`): with nothing recorded there is
 * nothing to save. Resolves to `{ due, days }`, `days` null when there is nothing to count.
 */
export function backupReminder({ lastBackupAt, oldestSessionAt }, now) {
  const from = Number.isFinite(lastBackupAt) ? lastBackupAt : Number.isFinite(oldestSessionAt) ? oldestSessionAt : null;
  if (from === null) return { due: false, days: null };
  const elapsed = now - from;
  return { due: elapsed >= BACKUP_REMINDER_DAYS * DAY_MS, days: Math.max(0, Math.floor(elapsed / DAY_MS)) };
}

/** The reminder line of the dashboard, or null when no reminder is due. */
export function backupReminderText(state, now) {
  const { due, days } = backupReminder(state, now);
  if (!due) return null;
  if (!Number.isFinite(state.lastBackupAt)) return 'Non hai ancora fatto un backup dei dati.';
  return `L'ultimo backup dei dati è di ${days} giorni fa.`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** The line of "Impostazioni" > "Backup" that says when the last backup was made. */
export function lastBackupText(lastBackupAt) {
  if (!Number.isFinite(lastBackupAt)) return 'Nessun backup fatto finora.';
  const d = new Date(lastBackupAt);
  return `Ultimo backup: ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()} alle ${pad2(d.getHours())}:${pad2(d.getMinutes())}.`;
}
