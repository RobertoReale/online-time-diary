// What the "Sincronizzazioni" section of "Impostazioni" shows (spec B5, row "Impostazioni";
// B3a point 3 and "Presupposto"; the risk-table row on reads that find no video for 24
// hours): when each phone source was last read and what went wrong, in plain Italian.
// Also the "Privacy" form's values (spec B7). Pure: no chrome.*, indexedDB or document, so node --test can check it (PLAN.md section 1,
// "Pure logic is separate from chrome.*"); dashboard.js reads `meta` and draws it.

import { HISTORY_SYNC_UNSUPPORTED_KEY, LAST_HISTORY_SYNC_KEY } from '../background/history-sync.js';
import {
  LAST_YT_HISTORY_VIDEO_KEY,
  YT_HISTORY_LAST_READ_KEY,
  YT_HISTORY_WARNING_KEY,
} from '../background/yt-history-sync.js';
import {
  MIN_SESSION_SEC_LIMITS,
  normalizeDomainEntry,
  normalizePrivacySettings,
  parseDomainList,
} from '../shared/privacy.js';
import { RETENTION_CHOICES, normalizeRetentionMonths, retentionCutoffDay } from '../background/retention.js';
import { isDay, orderedRange } from './journal-model.js';
import { nextLocalMidnight } from '../shared/utils.js';

/** The `meta` keys the section reads. */
export const SYNC_META_KEYS = Object.freeze([
  LAST_HISTORY_SYNC_KEY,
  HISTORY_SYNC_UNSUPPORTED_KEY,
  YT_HISTORY_LAST_READ_KEY,
  LAST_YT_HISTORY_VIDEO_KEY,
  YT_HISTORY_WARNING_KEY,
]);

/** Spec B3a, "Presupposto": shown under the sources, always. */
export const OTHER_COMPUTERS_NOTE =
  'Si presume che gli unici dispositivi sincronizzati con il tuo account Google siano questo PC e il telefono. ' +
  'Se altri computer sono sincronizzati con lo stesso account, le loro visite e i loro video vengono contati come "telefono".';

export const HISTORY_UNSUPPORTED_TEXT =
  'Questa versione di Chrome non indica quali visite sono state fatte su altri dispositivi, ' +
  'quindi la lettura della navigazione del telefono è disattivata.';

export const YT_NO_VIDEOS_WARNING_TEXT =
  'Da più di 24 ore la cronologia di YouTube non restituisce nessun video. Controlla di aver effettuato ' +
  "l'accesso a YouTube in Chrome; se l'accesso c'è, YouTube potrebbe aver cambiato la pagina della cronologia.";

/** Why a way of reading the YouTube history found no video, by the reason stored in `meta`. */
const REASONS = Object.freeze({
  'signed-out': "non risulta l'accesso a YouTube",
  'no-videos': 'la pagina non contiene video',
  'no-initial-data': 'la pagina non ha il formato atteso',
  'request-failed': 'la richiesta non è riuscita',
  'no-youtube-tab': 'nessuna scheda di YouTube aperta',
  'no-content-script': 'la scheda di YouTube non ha risposto (prova a ricaricarla)',
});

function pad2(n) {
  return String(n).padStart(2, '0');
}

function sameLocalDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * When `ms` was, seen from `now`, in plain Italian with a 24-hour time: "oggi alle 15:40",
 * "ieri alle 09:05", "il 27/11/2026 alle 21:00"; "mai" when `ms` is not a time.
 */
export function formatWhen(ms, now) {
  if (!Number.isFinite(ms)) return 'mai';
  const when = new Date(ms);
  const today = new Date(now);
  const time = `${pad2(when.getHours())}:${pad2(when.getMinutes())}`;
  if (sameLocalDay(when, today)) return `oggi alle ${time}`;
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (sameLocalDay(when, yesterday)) return `ieri alle ${time}`;
  return `il ${when.getDate()}/${when.getMonth() + 1}/${when.getFullYear()} alle ${time}`;
}

/** A reason stored by the YouTube history sync, in plain Italian ("http-503" included). */
export function reasonText(reason) {
  if (Object.hasOwn(REASONS, reason)) return REASONS[reason];
  const http = /^http-(\d+)$/.exec(String(reason ?? ''));
  if (http) return `YouTube ha risposto con l'errore ${http[1]}`;
  return reason ? String(reason) : 'motivo sconosciuto';
}

function count(n, one, many) {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** The lines about the last read of the YouTube history, from `meta.ytHistoryLastRead`. */
function ytReadDetails(lastRead) {
  if (!lastRead || typeof lastRead !== 'object') return [];
  const videos = Number.isFinite(lastRead.videos) ? lastRead.videos : 0;
  if (videos > 0) {
    const how = lastRead.mode === 'tab' ? 'tramite una scheda di YouTube aperta' : 'direttamente';
    const written = Number.isFinite(lastRead.written) ? lastRead.written : 0;
    return [`Letta ${how}: ${count(videos, 'video trovato', 'video trovati')}, ${count(written, 'nuovo registrato', 'nuovi registrati')}.`];
  }
  const reasons = lastRead.reasons ?? {};
  const lines = ['Nessun video trovato.'];
  if (reasons.worker) lines.push(`Lettura diretta: ${reasonText(reasons.worker)}.`);
  if (reasons.tab) lines.push(`Lettura da una scheda di YouTube: ${reasonText(reasons.tab)}.`);
  return lines;
}

/**
 * The sources of phone data, each `{ key, name, schedule, lastRead, details, warnings }`:
 * `lastRead` is when it was last read (formatWhen), `details` plain lines about that read,
 * `warnings` what needs the owner's attention. `meta` maps the SYNC_META_KEYS to their
 * stored values (missing ones undefined); `now` is the current time in ms.
 */
export function syncSources(meta, now) {
  const get = (key) => meta?.[key];

  const history = {
    key: 'chrome-sync',
    name: 'Navigazione di Chrome sul telefono',
    schedule: 'ogni 15 minuti',
    lastRead: formatWhen(get(LAST_HISTORY_SYNC_KEY), now),
    details: [],
    warnings: get(HISTORY_SYNC_UNSUPPORTED_KEY) === true ? [HISTORY_UNSUPPORTED_TEXT] : [],
  };

  const lastRead = get(YT_HISTORY_LAST_READ_KEY);
  const youtube = {
    key: 'yt-account',
    name: "Video guardati nell'app YouTube",
    schedule: 'ogni 20 minuti',
    lastRead: formatWhen(lastRead?.at, now),
    details: [
      ...ytReadDetails(lastRead),
      `Ultima lettura con almeno un video: ${formatWhen(get(LAST_YT_HISTORY_VIDEO_KEY), now)}.`,
    ],
    warnings: get(YT_HISTORY_WARNING_KEY) === true ? [YT_NO_VIDEOS_WARNING_TEXT] : [],
  };

  return [history, youtube];
}

// --- "Privacy" (spec B7, "Lista nera" and "Lista 'solo dominio'"; B1 file://; minimum
// session length): the form's values from the stored settings, and back.

/** The form fields (`{ blacklist, domainOnly, trackFile, minSessionSec }`) of `settings`. */
export function privacyFormValues(settings) {
  const value = normalizePrivacySettings(settings);
  return {
    blacklist: value.blacklist.join('\n'),
    domainOnly: value.domainOnly.join('\n'),
    trackFile: value.trackFile,
    minSessionSec: String(value.minSessionSec),
  };
}

function listEntries(text) {
  return String(text ?? '')
    .split(/[\s,;]+/)
    .filter((entry) => entry !== '');
}

/**
 * The settings to store from the form fields, as `{ settings }`, or `{ error }` in plain
 * Italian when a field is not valid: an entry that is not a domain, or a minimum length
 * that is not a whole number of seconds between the limits.
 */
export function readPrivacyForm(fields) {
  const lists = { blacklist: fields?.blacklist, domainOnly: fields?.domainOnly };
  for (const [name, text] of Object.entries(lists)) {
    const invalid = listEntries(text).filter((entry) => normalizeDomainEntry(entry) === '');
    if (invalid.length > 0) {
      const where = name === 'blacklist' ? 'Lista nera' : 'Lista "solo dominio"';
      return { error: `${where}: non ${invalid.length === 1 ? 'è un dominio' : 'sono domini'}: ${invalid.join(', ')}.` };
    }
  }
  const secText = String(fields?.minSessionSec ?? '').trim();
  const sec = Number(secText);
  const { min, max } = MIN_SESSION_SEC_LIMITS;
  if (!/^\d+$/.test(secText) || sec < min || sec > max) {
    return { error: `La durata minima deve essere un numero intero di secondi da ${min} a ${max}.` };
  }
  return {
    settings: {
      blacklist: parseDomainList(lists.blacklist),
      domainOnly: parseDomainList(lists.domainOnly),
      trackFile: fields?.trackFile === true,
      minSessionSec: sec,
    },
  };
}

// --- "Pausa" (spec B7): the same `meta.paused` (`{ until }`, null for no end) the popup
// sets and the tracker reads.

const MINUTE_MS = 60 * 1000;

/** The pause lengths offered, as `{ value, label }`. */
export const PAUSE_CHOICES = Object.freeze([
  { value: '30m', label: '30 minuti' },
  { value: '1h', label: '1 ora' },
  { value: '2h', label: '2 ore' },
  { value: '4h', label: '4 ore' },
  { value: 'tomorrow', label: 'Fino a domani' },
  { value: 'manual', label: 'Finché non la riprendo' },
]);

const PAUSE_MINUTES = Object.freeze({ '30m': 30, '1h': 60, '2h': 120, '4h': 240 });

/**
 * The `meta.paused.until` of a pause chosen at `now`: a time in ms, or null for a pause
 * without an end ("Finché non la riprendo"). Throws on an unknown choice.
 */
export function pauseUntilForChoice(choice, now) {
  if (Object.hasOwn(PAUSE_MINUTES, choice)) return now + PAUSE_MINUTES[choice] * MINUTE_MS;
  if (choice === 'tomorrow') return nextLocalMidnight(now);
  if (choice === 'manual') return null;
  throw new TypeError(`unknown pause choice: ${choice}`);
}

// --- "Conservazione" (spec B7): sessions kept for N months, or always.

/** The retention choices, as `{ value, label }`: "Sempre" first, then the months. */
export const RETENTION_OPTIONS = Object.freeze([
  { value: 'sempre', label: 'Sempre' },
  ...RETENTION_CHOICES.map((months) => ({ value: String(months), label: months === 1 ? '1 mese' : `${months} mesi` })),
]);

/** The select's value for the stored setting: 'sempre' or the months as text. */
export function retentionFormValue(months) {
  const value = normalizeRetentionMonths(months);
  return value === null ? 'sempre' : String(value);
}

/** The setting to store for the select's value: a number of months, or null for "Sempre". */
export function readRetentionForm(value) {
  return normalizeRetentionMonths(value);
}

/** `YYYY-MM-DD` as the dashboard writes a date: "30/10/2026". */
export function formatDay(day) {
  const [year, month, date] = day.split('-').map(Number);
  return `${date}/${month}/${year}`;
}

/** What the retention setting means at `now`, in one plain line. */
export function retentionText(months, now) {
  const cutoff = retentionCutoffDay(months, now);
  if (cutoff === null) return 'Le sessioni vengono conservate per sempre.';
  return `Vengono conservate le sessioni dal ${formatDay(cutoff)} in poi; i riepiloghi e i diari restano tutti.`;
}

/**
 * The question asked before a retention of `months` is saved, or null when nothing is
 * deleted ("Sempre").
 */
export function retentionConfirmText(months, now) {
  const cutoff = retentionCutoffDay(months, now);
  if (cutoff === null) return null;
  return (
    `Le sessioni dei giorni prima del ${formatDay(cutoff)} verranno cancellate adesso, e da domani ogni giorno quelle ` +
    'più vecchie del periodo scelto. I riepiloghi e i diari restano. Continuare?'
  );
}

/** The line shown once a retention of `months` is saved and applied, `removed` sessions gone. */
export function retentionDoneText(months, removed) {
  if (normalizeRetentionMonths(months) === null) return 'Impostazioni salvate.';
  if (removed === 0) return 'Impostazioni salvate. Nessuna sessione da cancellare.';
  return `Impostazioni salvate. ${removed === 1 ? 'Cancellata 1 sessione più vecchia' : `Cancellate ${removed} sessioni più vecchie`}.`;
}

// --- "Cancellazione" (spec B7): a day, a range, everything; each confirmed first.

/**
 * The deletion asked by the form, `{ from, to }` (`to` included) or `{ all: true }`, or
 * `{ error }` in plain Italian. `kind` is 'day' (field `day`), 'range' (`from`, `to`, in
 * either order) or 'all'.
 */
export function readDeletion(kind, fields) {
  if (kind === 'all') return { all: true };
  if (kind === 'day') {
    const day = fields?.day;
    return isDay(day) ? { from: day, to: day } : { error: 'Scegli il giorno da cancellare.' };
  }
  if (kind === 'range') {
    const { from, to } = fields ?? {};
    if (!isDay(from) || !isDay(to)) return { error: "Scegli l'inizio e la fine dell'intervallo da cancellare." };
    return orderedRange(from, to);
  }
  throw new TypeError(`unknown deletion kind: ${kind}`);
}

/** The question the confirmation dialog asks for `request` (a result of readDeletion). */
export function deletionConfirmText(request) {
  const never = "L'operazione non si può annullare.";
  if (request.all) {
    return (
      'Cancellare tutti i dati registrati? Sessioni, riepiloghi, diari e titoli dei video verranno eliminati; ' +
      `regole, categorie e impostazioni restano. ${never}`
    );
  }
  const what =
    request.from === request.to ? `del ${formatDay(request.from)}` : `dal ${formatDay(request.from)} al ${formatDay(request.to)}`;
  return `Cancellare le sessioni e i diari ${what}? I riepiloghi di quei giorni verranno ricalcolati. ${never}`;
}

/** The line shown once `request` is done; `sessions` is how many sessions were deleted. */
export function deletionDoneText(request, sessions) {
  const count = sessions === 1 ? '1 sessione' : `${sessions} sessioni`;
  if (request.all) return `Tutti i dati registrati sono stati cancellati (${count}).`;
  if (sessions === 0) return 'Nessuna sessione in quei giorni.';
  return sessions === 1 ? 'Cancellata 1 sessione.' : `Cancellate ${count}.`;
}
