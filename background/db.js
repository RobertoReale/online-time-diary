// The extension's local database (spec, "Modello dati"). The service worker, the
// dashboard and the popup share the chrome-extension:// origin, so they all open this
// same IndexedDB database.

import Dexie from '../lib/dexie.mjs';
import { journalRecord } from './journal.js';

export const DB_NAME = 'diario-attivita';

export const db = new Dexie(DB_NAME);

// Version 1 is frozen (PLAN.md invariant 8): an installed extension already holds a
// database built from it. A schema change adds db.version(2) with an upgrade function;
// it never edits this block. Dexie stores version n as IndexedDB version n * 10.
db.version(1).stores({
  sessions:  'id, start, day, device, source, domain, category, [day+category], yt.videoId',
  summaries: 'day',          // summary computed per day
  journals:  'day',          // text journal per day
  rules:     '++id, type',   // classification rules
  overrides: 'key',          // the user's manual corrections
  ytSeen:    'key',          // videoId|day pairs already recorded (deduplication)
  ytMeta:    'videoId',      // cache of video title, channel and duration
  meta:      'key'           // sync state, schema version
});

/** Writes a session, replacing any stored session with the same `id`. */
export function putSession(session) {
  return db.sessions.put(session);
}

/**
 * Sessions whose `start` lies in the half-open interval [startMs, endMs), oldest first.
 * Sessions are split at midnight (spec, "Come nasce una sessione"), so a day's sessions
 * are the ones that start within it.
 */
export function getSessionsBetween(startMs, endMs) {
  return db.sessions.where('start').between(startMs, endMs, true, false).toArray();
}

/** The value stored under `key` in the meta table, or undefined. */
export async function getMeta(key) {
  const record = await db.meta.get(key);
  return record?.value;
}

/** Stores `value` under `key` in the meta table, replacing any previous value. */
export function setMeta(key, value) {
  return db.meta.put({ key, value });
}

/**
 * Builds the journal of `day` from its stored sessions and summary, stores it in `journals`
 * stamped `builtAt` (spec B6) and resolves to the stored row. The service worker's schedule
 * and the dashboard's requests both build through here.
 */
export function storeJournal(day, builtAt) {
  return db.transaction('rw', db.sessions, db.summaries, db.journals, async () => {
    const [sessions, summary] = await Promise.all([db.sessions.where('day').equals(day).toArray(), db.summaries.get(day)]);
    const record = journalRecord(day, sessions, summary, builtAt);
    await db.journals.put(record);
    return record;
  });
}

// Deletion (spec B7, "Cancellazione" and "Conservazione"). Summaries are derived from the
// sessions (PLAN.md invariant 10), so the summary of every day whose sessions are deleted
// is computed again from what is left: an empty summary, as "Settimana / Mese" stores for a
// day without data.

/**
 * Deletes everything recorded on the days from `fromDay` to `toDay` (`YYYY-MM-DD`, both
 * included): their sessions and their journals, then computes their summaries again with
 * `computeSummary(day, sessions)`. The ytSeen rows stay: they hold only a video id and a
 * day, and without them the next read of the YouTube history would record the deleted
 * videos again. Resolves to `{ days, sessions }`: the days whose summary was computed
 * again (the ones that had sessions or a summary), oldest first, and how many sessions
 * were deleted.
 */
export function deleteDays(fromDay, toDay, computeSummary) {
  return db.transaction('rw', db.sessions, db.summaries, db.journals, async () => {
    const inRange = (table) => table.where('day').between(fromDay, toDay, true, true);
    const [sessionDays, summaryDays] = await Promise.all([
      inRange(db.sessions).uniqueKeys(),
      inRange(db.summaries).primaryKeys(),
    ]);
    const sessions = await inRange(db.sessions).delete();
    await inRange(db.journals).delete();
    const days = [...new Set([...sessionDays, ...summaryDays])].sort();
    for (const day of days) {
      const left = await db.sessions.where('day').equals(day).toArray();
      await db.summaries.put(computeSummary(day, left));
    }
    return { days, sessions };
  });
}

/** The tables "Cancella tutto" empties: every recorded datum; settings and rules stay. */
export const RECORDED_DATA_TABLES = Object.freeze(['sessions', 'summaries', 'journals', 'ytSeen', 'ytMeta']);

/**
 * Deletes every recorded datum: sessions, summaries, journals, the ytSeen rows and the
 * cache of video titles. The classification rules, the manual corrections and `meta`
 * (pause, retention, categories, the state of the phone syncs) stay. Resolves to the number
 * of sessions deleted.
 */
export function deleteEverything() {
  const tables = RECORDED_DATA_TABLES.map((name) => db.table(name));
  return db.transaction('rw', tables, async () => {
    const sessions = await db.sessions.count();
    await Promise.all(tables.map((table) => table.clear()));
    return sessions;
  });
}

/**
 * Retention: deletes the sessions of the days before `day` (`YYYY-MM-DD`) and nothing
 * else. Their summaries and journals are kept, so the past days keep their totals.
 * Resolves to the number of sessions deleted.
 */
export function deleteSessionsBefore(day) {
  return db.sessions.where('day').below(day).delete();
}

/** Message sent to the service worker when `rules` or `overrides` change from a page. */
export const RULES_CHANGED_MESSAGE = 'rules-changed';

const notifiedTransactions = new WeakSet();
let classificationChangeListener = null;

function notifyClassificationChanged() {
  if (classificationChangeListener) {
    classificationChangeListener();
    return;
  }
  if (typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
    chrome.runtime.sendMessage({ type: RULES_CHANGED_MESSAGE }).catch(() => {});
  }
}

function watchClassificationTable(table) {
  const scheduleForTx = (tx) => {
    if (!tx || notifiedTransactions.has(tx)) return;
    notifiedTransactions.add(tx);
    tx.on('complete', notifyClassificationChanged);
  };
  table.hook('creating', (_pk, _obj, tx) => {
    scheduleForTx(tx);
  });
  table.hook('updating', (_mods, _pk, _obj, tx) => {
    scheduleForTx(tx);
  });
  table.hook('deleting', (_pk, _obj, tx) => {
    scheduleForTx(tx);
  });
}

watchClassificationTable(db.rules);
watchClassificationTable(db.overrides);

/**
 * Registers an in-process listener (used by the service worker) called whenever a
 * transaction mutating `rules` or `overrides` commits in this context.
 */
export function onClassificationChange(listener) {
  classificationChangeListener = typeof listener === 'function' ? listener : null;
}

/** Writes a classification rule (adds when `id` is omitted, updates otherwise). */
export function putRule(rule) {
  return db.rules.put({ ...rule });
}

/** Deletes the classification rule with `id`. */
export function deleteRule(id) {
  return db.rules.delete(id);
}

/** Writes a manual category override (`{ key, category }`). */
export function putOverride(override) {
  return db.overrides.put({ ...override });
}

/** Deletes the manual override with `key`. */
export function deleteOverride(key) {
  return db.overrides.delete(key);
}
