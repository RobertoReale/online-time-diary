// The extension's local database (spec, "Modello dati"). The service worker, the
// dashboard and the popup share the chrome-extension:// origin, so they all open this
// same IndexedDB database.

import Dexie from '../lib/dexie.mjs';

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
