// Service worker entry (Manifest V3, module). Chrome stops it after about 30 s idle and
// starts it again on the next event, so it keeps no important state only in memory
// (PLAN.md invariant 4). It logs nothing when everything works.

import {
  db,
  deleteDays,
  deleteEverything,
  deleteSessionsBefore,
  getMeta,
  setMeta,
  storeJournal,
  RULES_CHANGED_MESSAGE,
  onClassificationChange,
} from './db.js';
import { createTracker } from './tracker.js';
import { createHistorySync } from './history-sync.js';
import { BACKFILL_META_KEY, BACKFILL_RUN_MESSAGE, LIVE_SOURCES, TRACKING_STARTED_META_KEY, createBackfill } from './backfill.js';
import {
  TAKEOUT_IMPORT_MESSAGE,
  TAKEOUT_PART_MESSAGE,
  TAKEOUT_PROGRESS_MESSAGE,
  createTakeoutImport,
  createTakeoutParts,
} from './takeout-import.js';
import { createYtHistorySync, pcVideoDayKeys } from './yt-history-sync.js';
import { fillMeta, lookupOEmbed, ytSeenEntries } from './yt-meta.js';
import { SUMMARY_VERSION, SUMMARY_VERSION_KEY, computeDaySummary, createDataChangedNotifier } from './summary.js';
import { createJournalScheduler } from './journal-schedule.js';
import { RETENTION_META_KEY, createRetention } from './retention.js';
import { HUB_PUSH_META_KEY, createHubPush } from './hub-push.js';
import { LAST_BACKUP_META_KEY, backupReminder } from './backup.js';
import {
  RECLASSIFY_BATCH_SIZE,
  RECLASSIFY_META_KEY,
  classify,
  createReclassifier,
  mergeProgressOnReset,
  stepReclassification,
} from './classifier.js';
import { DEFAULT_RULES } from '../shared/categories.js';
import { PRIVACY_SETTINGS_KEY, applyPrivacy, normalizePrivacySettings } from '../shared/privacy.js';
import { localDay } from '../shared/utils.js';

// Open the database at start-up, so that a broken schema shows up at once among the
// extension's errors instead of at the first write.
db.open().catch((error) => {
  console.error('Diario Attività: impossibile aprire il database.', error);
});

/** Loads the initial classification rules into `rules` when the table is empty (spec B4). */
async function seedDefaultRules() {
  await db.transaction('rw', db.rules, async () => {
    if ((await db.rules.count()) > 0) return;
    await db.rules.bulkAdd(DEFAULT_RULES.map((rule) => ({ ...rule })));
  });
}

// Registered synchronously at start-up so Chrome wakes the worker for the install event.
// On an install or an update it also marks when live recording began and, the first time,
// imports the history from before then (PLAN.md task M9.1; `backfill` is defined below and
// exists by the time the event arrives).
chrome.runtime.onInstalled.addListener((details) => {
  seedDefaultRules().catch((error) => {
    console.error('Diario Attività: impossibile caricare le regole predefinite.', error);
  });
  backfill.installed(details?.reason).catch((error) => {
    console.error('Diario Attività: impossibile importare la cronologia di Chrome.', error);
  });
});

// The request function of the oEmbed lookup (spec B2), which lets through no other URL:
// this is one of the only two requests the extension may make (PLAN.md invariant 1).
function oembedRequest(url, init) {
  return url.startsWith('https://www.youtube.com/oembed?') ? fetch(url, init) : Promise.reject(new Error(`refused: ${url}`));
}

// The `data-changed` message (spec B5), at most once every 5 s; the time of the last one is
// kept in chrome.storage.session. It is not awaited: with no extension page open nobody
// receives it, which is normal, and a page that never answers must not hold the writes up.
const notifyDataChanged = createDataChangedNotifier({
  storage: chrome.storage.session,
  send: (message) => {
    chrome.runtime.sendMessage(message).catch(() => {});
  },
});

/**
 * Recomputes and stores the summary of each of `days` from its sessions (spec, "Riepilogo
 * giornaliero"). Called inside the write's transaction, so the summary and the sessions
 * change together and two writes cannot store their summaries out of order.
 */
async function refreshSummaries(days) {
  for (const day of days) {
    const sessions = await db.sessions.where('day').equals(day).toArray();
    await db.summaries.put(computeDaySummary(day, sessions));
  }
}

/** Tells the open extension pages that `days` changed; a failure here never fails a write. */
async function announce(days) {
  try {
    await notifyDataChanged([...days]);
  } catch (error) {
    console.error('Diario Attività: impossibile avvisare le pagine del cambiamento.', error);
  }
}

function daysOf(records) {
  return new Set(records.map((record) => record.day));
}

/**
 * The privacy settings of "Impostazioni" (spec B7), from chrome.storage.local and not from
 * the database: a blacklisted domain is never written to the database, the list included.
 */
async function privacySettings() {
  const stored = await chrome.storage.local.get(PRIVACY_SETTINGS_KEY);
  return normalizePrivacySettings(stored[PRIVACY_SETTINGS_KEY]);
}

/**
 * Writes session records, classifying them when `classifySessions` is true (every live
 * write; `diarioDebug.seed` leaves seeded categories as given), with the ytSeen row of
 * every video and day among them (spec B2) when `ytSeen` is true, then the summaries of
 * their days, and announces those days. Today is among them whenever the tracker writes;
 * a session closed across midnight, or after a sleep, also touches the day before, whose
 * stored summary would otherwise stay behind.
 *
 * Every session reaches the database through here, and here first through applyPrivacy
 * (PLAN.md invariant 12): a blacklisted domain is dropped before anything (session, ytSeen
 * row, summary) is derived from it, a "solo dominio" one is stripped to its domain.
 * With `skipExisting`, a record whose id is already stored is left out, so an import never
 * overwrites recorded data (PLAN.md invariant 13). With `summaries: false` the summaries
 * are neither recomputed nor announced: the Takeout import does that afterwards, in
 * resumable blocks (PLAN.md phase M9). Resolves to the records written.
 */
async function writeSessions(input, { ytSeen = false, classifySessions = false, skipExisting = false, summaries = true } = {}) {
  if (input.length === 0) return [];
  // Read before the transaction: Dexie ends a transaction that awaits anything else.
  const settings = await privacySettings();
  const records = input.map((record) => applyPrivacy(record, settings)).filter(Boolean);
  if (records.length === 0) return [];
  const days = new Set();
  const tables = classifySessions
    ? [db.sessions, db.ytSeen, db.summaries, db.rules, db.overrides]
    : [db.sessions, db.ytSeen, db.summaries];
  const written = await db.transaction('rw', tables, async () => {
    let toWrite = records;
    if (skipExisting) {
      const stored = await db.sessions.bulkGet(records.map((record) => record.id));
      toWrite = records.filter((_record, i) => !stored[i]);
      if (toWrite.length === 0) return [];
    }
    for (const day of daysOf(toWrite)) days.add(day);
    if (classifySessions) {
      const [rules, overrides] = await Promise.all([db.rules.toArray(), db.overrides.toArray()]);
      toWrite = toWrite.map((record) => ({ ...record, ...classify(record, rules, overrides) }));
    }
    await db.sessions.bulkPut(toWrite);
    const seen = ytSeen ? ytSeenEntries(toWrite) : [];
    if (seen.length > 0) await db.ytSeen.bulkPut(seen);
    if (summaries) await refreshSummaries(days);
    return toWrite;
  });
  if (summaries && written.length > 0) await announce(days);
  return written;
}

/** The live write of the tracker and of both syncs. Resolves to the records written. */
function putSessions(records) {
  return writeSessions(records, { ytSeen: true, classifySessions: true });
}

/**
 * The write of the history backfill (PLAN.md task M9.1): like the live one, except that a
 * session already stored is never replaced (invariant 13). A phone visit B3a has already
 * read keeps its `chrome_sync` record, which has the same `sync-<visitId>` id.
 */
function putNewSessions(records) {
  return writeSessions(records, { ytSeen: true, classifySessions: true, skipExisting: true });
}

/** Fills the title and channel the stored sessions of a video lack; known values stay. */
async function fillVideoMeta(videoId, meta) {
  const days = new Set();
  await db.transaction('rw', db.sessions, db.summaries, db.rules, db.overrides, async () => {
    const [rules, overrides] = await Promise.all([db.rules.toArray(), db.overrides.toArray()]);
    await db.sessions
      .where('yt.videoId')
      .equals(videoId)
      .modify((session) => {
        const known = { title: session.title || null, channel: session.yt.channel, channelUrl: session.yt.channelUrl };
        const filled = fillMeta(known, meta);
        session.title = filled.title ?? '';
        session.yt.channel = filled.channel;
        session.yt.channelUrl = filled.channelUrl;
        const { category, categorySource } = classify(session, rules, overrides);
        session.category = category;
        session.categorySource = categorySource;
        days.add(session.day);
      });
    // The channel names of the YouTube block (topChannels) may have changed.
    await refreshSummaries(days);
  });
  await announce(days);
}

// Reclassifies all stored sessions in blocks of 500 whenever `rules` or `overrides` change
// (spec B4, PLAN.md invariant 10), keeping progress in `meta` so an interrupted run
// resumes when Chrome restarts the worker.
const reclassifier = createReclassifier({
  batchSize: RECLASSIFY_BATCH_SIZE,
  store: {
    resetProgress() {
      return db.transaction('rw', [db.meta, db.sessions], async () => {
        const [prev, count] = await Promise.all([
          db.meta.get(RECLASSIFY_META_KEY),
          db.sessions.count(),
        ]);
        if (count === 0 && !prev?.value) return false;
        await db.meta.put({
          key: RECLASSIFY_META_KEY,
          value: mergeProgressOnReset(prev?.value),
        });
        return true;
      });
    },
    step(batchSize) {
      return db.transaction('rw', [db.sessions, db.rules, db.overrides, db.summaries, db.meta], () =>
        stepReclassification(
          {
            getProgress: async () => (await db.meta.get(RECLASSIFY_META_KEY))?.value,
            setProgress: (value) => db.meta.put({ key: RECLASSIFY_META_KEY, value }),
            clearProgress: () => db.meta.delete(RECLASSIFY_META_KEY),
            readSessionBatch: (lastId, limit) =>
              lastId == null
                ? db.sessions.orderBy('id').limit(limit).toArray()
                : db.sessions.where('id').above(lastId).limit(limit).toArray(),
            readRules: () => db.rules.toArray(),
            readOverrides: () => db.overrides.toArray(),
            applySessionUpdates: (updates) => db.sessions.bulkUpdate(updates),
            recomputeSummaries: (days) => refreshSummaries(days),
          },
          batchSize,
        ),
      );
    },
    announce,
  },
});

onClassificationChange(() => {
  reclassifier.schedule().catch((error) => {
    console.error('Diario Attività: impossibile riclassificare le sessioni.', error);
  });
});

reclassifier.resume().catch((error) => {
  console.error('Diario Attività: impossibile riprendere la riclassificazione.', error);
});

/**
 * Whether the backup reminder is due at `at` (spec B7, "Backup"): 7 days after the last
 * export, or after the oldest recorded session when there has never been one. The tracker
 * asks at every check of the current activity, so the badge follows within 30 s.
 */
async function getBackupDue(at) {
  const [lastBackupAt, oldest] = await Promise.all([getMeta(LAST_BACKUP_META_KEY), db.sessions.orderBy('start').first()]);
  return backupReminder({ lastBackupAt, oldestSessionAt: oldest?.start }, at).due;
}

// The tracker: tabs (spec B1) and YouTube videos (B2). Its listeners are added now, while
// the script first runs: Chrome only wakes a stopped worker for listeners added
// synchronously at start-up.
const tracker = createTracker({
  chrome,
  store: {
    putSessions,
    getSettings: privacySettings,
    getPaused: () => getMeta('paused'),
    clearPaused: () => db.meta.delete('paused'),
    getBackupDue,
    getYtMeta: (videoId) => db.ytMeta.get(videoId),
    putYtMeta: (record) => db.ytMeta.put(record),
    fillVideoMeta,
  },
  lookupMeta: (videoId) => lookupOEmbed(videoId, { fetchImpl: oembedRequest }),
});
tracker.register().catch((error) => {
  console.error('Diario Attività: impossibile avviare il tracciamento delle schede.', error);
});

// The phone's Chrome visits, read from the synced history every 15 minutes (spec B3a).
// They are written like the tracker's sessions: classified, with their ytSeen rows.
const historySync = createHistorySync({
  chrome,
  store: { getMeta, setMeta, putSessions },
});
historySync.register().catch((error) => {
  console.error('Diario Attività: impossibile avviare la lettura della cronologia sincronizzata.', error);
});

// This PC's Chrome history from before live recording began (PLAN.md task M9.1): run once
// after the install (see onInstalled above) or on demand, and resumed here when the
// worker's stop interrupted it.
const backfill = createBackfill({
  chrome,
  store: {
    getMeta,
    setMeta,
    async oldestLiveStart() {
      const oldest = await db.sessions
        .orderBy('start')
        .filter((session) => LIVE_SOURCES.includes(session.source))
        .first();
      return oldest?.start;
    },
    putNewSessions,
  },
});
backfill.resume().catch((error) => {
  console.error('Diario Attività: impossibile riprendere la lettura della cronologia di Chrome.', error);
});

/** How many keys one Dexie query is given at a time while the Takeout import reads. */
const TAKEOUT_READ_CHUNK = 1000;

/**
 * The stored sessions a Takeout import can match (existingLookup in takeout-import.js):
 * those with one of `ids`, those of one of `videoIds`, and those with a search that start
 * between `searchFrom` and `searchTo`.
 */
async function takeoutExistingSessions({ ids, videoIds, searchFrom, searchTo }) {
  const found = new Map();
  const keep = (sessions) => {
    for (const session of sessions) if (session) found.set(session.id, session);
  };
  for (let i = 0; i < ids.length; i += TAKEOUT_READ_CHUNK) {
    keep(await db.sessions.bulkGet(ids.slice(i, i + TAKEOUT_READ_CHUNK)));
  }
  for (let i = 0; i < videoIds.length; i += TAKEOUT_READ_CHUNK) {
    keep(await db.sessions.where('yt.videoId').anyOf(videoIds.slice(i, i + TAKEOUT_READ_CHUNK)).toArray());
  }
  if (Number.isFinite(searchFrom) && Number.isFinite(searchTo)) {
    keep(await db.sessions.where('start').between(searchFrom, searchTo, true, true).filter((session) => session.search != null).toArray());
  }
  return [...found.values()];
}

// The Google Takeout import (spec A2, PLAN.md task M9.3), driven by the `takeout-import`
// message of an extension page, which receives a `takeout-import-progress` message after
// every step. New sessions go through the same filter and classifier as every write and
// never replace a stored one; the summaries follow in resumable blocks, finished here when
// the worker's stop interrupted them.
const takeoutImport = createTakeoutImport({
  store: {
    getMeta,
    setMeta,
    trackingStartedAt: () => backfill.ensureTrackingStart(),
    async backfillOldest() {
      const oldest = (await getMeta(BACKFILL_META_KEY))?.oldest;
      return Number.isFinite(oldest) ? oldest : null;
    },
    existingSessions: takeoutExistingSessions,
    putNewSessions: (records) => writeSessions(records, { ytSeen: true, classifySessions: true, skipExisting: true, summaries: false }),
    updateSessions: (updates) => db.transaction('rw', db.sessions, () => db.sessions.bulkUpdate(updates)),
    recomputeSummaries: (days) => db.transaction('rw', db.sessions, db.summaries, () => refreshSummaries(days)),
    announce,
    progress(state) {
      // Not awaited: with no extension page open nobody receives it, which is normal.
      chrome.runtime.sendMessage({ type: TAKEOUT_PROGRESS_MESSAGE, ...state }).catch(() => {});
    },
  },
});
// The events of an import the dashboard sends in parts (PLAN.md task M9.4).
const takeoutParts = createTakeoutParts();

/** The events of a `takeout-import` message: given in it, or sent before in parts. */
function takeoutEvents(message) {
  return typeof message.importId === 'string' ? takeoutParts.take(message.importId, message.count) : message.events;
}

takeoutImport.resume().catch((error) => {
  console.error('Diario Attività: impossibile completare l\'importazione da Google Takeout.', error);
});

/** How many days the summary upgrade recomputes in one transaction. */
const SUMMARY_UPGRADE_BLOCK = 50;

/**
 * Recomputes, once, the stored summaries an older SUMMARY_VERSION computed differently:
 * version 2 counts the estimated length of unmeasured videos, so only the days holding an
 * estimated video change; their journals already built are built again. Days are taken from their sessions, so a day whose sessions the
 * retention deleted keeps its summary. An interrupted run starts again at the next start.
 */
async function upgradeSummaries() {
  const stored = await getMeta(SUMMARY_VERSION_KEY);
  if (Number.isFinite(stored) && stored >= SUMMARY_VERSION) return;
  const days = new Set();
  await db.sessions
    .where('yt.videoId')
    .above('')
    .each((session) => {
      if (session.estimated === true && session.day) days.add(session.day);
    });
  const list = [...days].sort();
  for (let i = 0; i < list.length; i += SUMMARY_UPGRADE_BLOCK) {
    const block = list.slice(i, i + SUMMARY_UPGRADE_BLOCK);
    await db.transaction('rw', db.sessions, db.summaries, () => refreshSummaries(block));
    // A journal already built says what the old summary said ("0 min guardati"): build it
    // again, with its own time, so a complete journal stays complete.
    for (const journal of await db.journals.bulkGet(block)) {
      if (journal) await storeJournal(journal.day, journal.builtAt);
    }
  }
  await setMeta(SUMMARY_VERSION_KEY, SUMMARY_VERSION);
  if (list.length > 0) await announce(list);
}

upgradeSummaries().catch((error) => {
  console.error('Diario Attività: impossibile aggiornare i riepiloghi.', error);
});

// The request function of mode 1 of the YouTube history read (spec B3b), which lets through
// no other URL: this is one of the only two requests the extension may make (invariant 1).
function historyPageRequest(url, init) {
  return url === 'https://www.youtube.com/feed/history' ? fetch(url, init) : Promise.reject(new Error(`refused: ${url}`));
}

// Videos watched with the YouTube account on any device, read from the history page every
// 20 minutes (spec B3b). They are written like the tracker's sessions: classified, with
// their ytSeen rows, which is what makes the next read skip them.
const ytHistorySync = createYtHistorySync({
  chrome,
  store: {
    getMeta,
    setMeta,
    putSessions,
    async pcVideoKeys(days) {
      return pcVideoDayKeys(await db.sessions.where('day').anyOf(days).toArray());
    },
    async seenKeys(keys) {
      const rows = await db.ytSeen.bulkGet(keys);
      return new Set(rows.filter(Boolean).map((row) => row.key));
    },
  },
  request: historyPageRequest,
});
ytHistorySync.register().catch((error) => {
  console.error('Diario Attività: impossibile avviare la lettura della cronologia di YouTube.', error);
});

// The daily journals (spec B6, "Quando"): yesterday's at 00:05, the missing days when
// Chrome starts. The days that have data are the distinct values of the sessions' day index
// (a summary is not enough: "Settimana / Mese" stores empty ones for days without data).
const journalScheduler = createJournalScheduler({
  chrome,
  store: {
    sessionDays: () => db.sessions.orderBy('day').uniqueKeys(),
    journals: () => db.journals.toArray(),
    build: storeJournal,
  },
});
journalScheduler.register().catch((error) => {
  console.error('Diario Attività: impossibile programmare il diario giornaliero.', error);
});

// Retention (spec B7, "Conservazione"): once a day the sessions older than the setting
// allows are deleted; their summaries and journals stay, so the past keeps its totals.
const retention = createRetention({
  chrome,
  store: {
    getMonths: () => getMeta(RETENTION_META_KEY),
    removeSessionsBefore: deleteSessionsBefore,
  },
});
retention.register().catch((error) => {
  console.error('Diario Attività: impossibile programmare la conservazione dei dati.', error);
});

// The owner's local archive (PLAN.md task M10.1): every hour, and once when Chrome starts,
// the sessions go to a program on this PC through native messaging, in pages read one at a
// time (a full run by primary key, the last 14 days by the `day` index). It only reads.
const hubPush = createHubPush({
  chrome,
  store: {
    getState: () => getMeta(HUB_PUSH_META_KEY),
    setState: (state) => setMeta(HUB_PUSH_META_KEY, state),
    sessionsFromDay: (day) => db.sessions.where('day').aboveOrEqual(day).toArray(),
    sessionsAfter: (id, limit) =>
      (id === null ? db.sessions.orderBy(':id') : db.sessions.where(':id').above(id)).limit(limit).toArray(),
  },
});
hubPush.register().catch((error) => {
  console.error("Diario Attività: impossibile programmare l'invio all'archivio personale.", error);
});

/**
 * Deletion from "Impostazioni" (spec B7, "Cancellazione"): `{ from, to }` deletes the days
 * from `from` to `to` (`YYYY-MM-DD`, both included) and computes their summaries again;
 * `{ all: true }` deletes every recorded datum. Resolves to `{ sessions, days }`: how many
 * sessions were deleted and the days whose summary changed (none when everything goes).
 */
async function deleteData(request) {
  await reclassifier.settled();
  if (request?.all === true) {
    const sessions = await deleteEverything();
    await announce([localDay(Date.now())]);
    return { sessions, days: [] };
  }
  const { from, to } = request ?? {};
  const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (!isDay(from) || !isDay(to) || from > to) throw new Error(`invalid range: ${from}..${to}`);
  const result = await deleteDays(from, to, computeDaySummary);
  await announce(result.days);
  return result;
}

// Hooks for the debug page and the end-to-end tests, which call them through
// serviceWorker.evaluate() (PLAN.md, "Project conventions"). They never send anything
// anywhere.
self.diarioDebug = {
  /**
   * Closes and writes the current activity and every YouTube video activity, then opens
   * them again for the same tabs. Resolves to the session records written.
   */
  flush() {
    return tracker.flush();
  },

  /**
   * Fixes the idle state the tracker uses ('active', 'idle', 'locked'), or gives it back
   * to Chrome with null. Chrome takes it from the operating system, so the end-to-end
   * tests set 'active' to record the same way on a PC nobody is using.
   */
  setIdleOverride(state) {
    return tracker.setIdleOverride(state);
  },

  /**
   * Reads the synced history now, as the alarm does every 15 minutes (spec B3a).
   * Resolves to `{ status: 'ok' | 'unsupported', written }`.
   */
  historySync() {
    return historySync.run();
  },

  /**
   * Reads the YouTube history page now, as the alarm does every 20 minutes (spec B3b).
   * Resolves to the outcome stored in `meta.ytHistoryLastRead`.
   */
  ytHistorySync() {
    return ytHistorySync.run();
  },

  /**
   * Imports this PC's Chrome history from before `meta.trackingStartedAt` now (PLAN.md task
   * M9.1). Resolves to the final `meta.backfill` (`{ state, done, total, oldest, newest }`)
   * with `added`, the number of sessions this run wrote.
   */
  runBackfill() {
    return backfill.run();
  },

  /**
   * Sets `meta.trackingStartedAt` (ms), the time live recording began, which the extension
   * itself never changes once set: tests move it to bring visits into the backfill.
   */
  setTrackingStartedAt(at) {
    if (!Number.isFinite(at)) throw new Error(`invalid time: ${at}`);
    return setMeta(TRACKING_STARTED_META_KEY, at);
  },

  /** Every stored session, oldest first. */
  allSessions() {
    return db.sessions.orderBy('start').toArray();
  },

  /** Every ytSeen row (`{ key, videoId, day }`), by key. */
  allYtSeen() {
    return db.ytSeen.toArray();
  },

  /**
   * Stores the given session records as they are, except for the privacy filter every
   * write applies (blacklist, "solo dominio", `file://`); a record with an existing id
   * replaces it. Like every write, it recomputes the summaries of their days and sends
   * `data-changed` (throttled).
   */
  async seed(sessions) {
    await writeSessions(sessions);
  },

  /** The stored summary of `day` (`YYYY-MM-DD`), or undefined. */
  summary(day) {
    return db.summaries.get(day);
  },

  /**
   * Runs the start-up catch-up of the journals now, as when Chrome starts (spec B6).
   * Resolves to the days built, oldest first.
   */
  journalCatchUp() {
    return journalScheduler.catchUp();
  },

  /** Runs what the 00:05 alarm does now. Resolves to the days built. */
  journalDaily() {
    return journalScheduler.daily();
  },

  /** Every stored journal (`{ day, text, builtAt }`), by day. */
  allJournals() {
    return db.journals.toArray();
  },

  /**
   * Applies the retention setting now, as the daily alarm does (spec B7). Resolves to
   * `{ months, cutoff, removed }`.
   */
  applyRetention() {
    return retention.run();
  },

  /**
   * Resolves when the reclassification that follows the last import from "Impostazioni" >
   * "Backup" has finished.
   */
  async backupSettled() {
    await importFollowUp;
    await reclassifier.settled();
  },

  /** Empties every table of the database. */
  async clearAll() {
    await db.transaction('rw', db.tables, () => Promise.all(db.tables.map((table) => table.clear())));
    await reclassifier.settled();
  },
};

// Messages from extension pages (debug page's "Salva ora", the pause buttons of the popup
// and of "Impostazioni", the deletion and retention of "Impostazioni", the Takeout import):
// extension pages cannot reach self.diarioDebug or tracker directly, so they ask through
// runtime messaging, which stays inside the extension.
const DEBUG_FLUSH_MESSAGE = 'debug-flush';
const PAUSE_CHANGED_MESSAGE = 'pause-changed';
const DELETE_DATA_MESSAGE = 'delete-data';
const RETENTION_CHANGED_MESSAGE = 'retention-changed';
const BACKUP_CHANGED_MESSAGE = 'backup-changed';

// What follows an import (the reclassification of the merged sessions), for
// diarioDebug.backupSettled().
let importFollowUp = Promise.resolve();

/**
 * After an export (`meta.lastBackupAt` changed) or an import from "Impostazioni" > "Backup"
 * (spec B7). The badge is brought up to date at once. After an import, `days` are the days
 * that received sessions: the open pages are told, and every session is classified again
 * with the rules now stored (PLAN.md invariant 10), since the imported ones carry the
 * categories of the rules of the browser they were exported from. That runs on after the
 * answer, in blocks, like any reclassification.
 */
async function backupChanged(message) {
  if (message.imported === true) {
    importFollowUp = reclassifier.schedule().catch((error) => {
      console.error('Diario Attività: impossibile riclassificare le sessioni importate.', error);
    });
    const days = Array.isArray(message.days) ? message.days.filter((day) => typeof day === 'string') : [];
    await announce(days.length > 0 ? days : [localDay(Date.now())]);
  }
  await tracker.sync();
  return {};
}

/** Answers `sendResponse` with `{ ok: true, ...result }` or `{ ok: false, error }`. */
function answer(promise, sendResponse) {
  promise.then(
    (result) => sendResponse({ ok: true, ...result }),
    (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
  );
  // Keeps the channel open for the asynchronous answer.
  return true;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === DEBUG_FLUSH_MESSAGE) {
    tracker.flush().then(
      (records) => sendResponse({ ok: true, written: records.length }),
      (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
    );
    // Keeps the channel open for the asynchronous answer.
    return true;
  }
  if (message?.type === PAUSE_CHANGED_MESSAGE) {
    tracker.sync().then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
    );
    return true;
  }
  if (message?.type === DELETE_DATA_MESSAGE) {
    return answer(deleteData(message), sendResponse);
  }
  if (message?.type === RETENTION_CHANGED_MESSAGE) {
    return answer(retention.run(), sendResponse);
  }
  if (message?.type === BACKUP_CHANGED_MESSAGE) {
    return answer(backupChanged(message), sendResponse);
  }
  if (message?.type === TAKEOUT_PART_MESSAGE) {
    return answer(Promise.resolve().then(() => ({ received: takeoutParts.add(message.importId, message.events) })), sendResponse);
  }
  if (message?.type === TAKEOUT_IMPORT_MESSAGE) {
    return answer(Promise.resolve().then(() => takeoutImport.run(takeoutEvents(message))), sendResponse);
  }
  if (message?.type === BACKFILL_RUN_MESSAGE) {
    return answer(backfill.run(), sendResponse);
  }
  if (message?.type === RULES_CHANGED_MESSAGE) {
    reclassifier.schedule().then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
    );
    return true;
  }
  return undefined;
});
