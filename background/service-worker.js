// Service worker entry (Manifest V3, module). Chrome stops it after about 30 s idle and
// starts it again on the next event, so it keeps no important state only in memory
// (PLAN.md invariant 4). It logs nothing when everything works.

import { db, getMeta } from './db.js';
import { createTracker } from './tracker.js';

// Open the database at start-up, so that a broken schema shows up at once among the
// extension's errors instead of at the first write.
db.open().catch((error) => {
  console.error('Diario Attività: impossibile aprire il database.', error);
});

// The tab tracker (spec B1). Its listeners are added now, while the script first runs:
// Chrome only wakes a stopped worker for listeners added synchronously at start-up.
const tracker = createTracker({
  chrome,
  store: {
    putSessions: (records) => db.sessions.bulkPut(records),
    getPaused: () => getMeta('paused'),
    clearPaused: () => db.meta.delete('paused'),
  },
});
tracker.register().catch((error) => {
  console.error('Diario Attività: impossibile avviare il tracciamento delle schede.', error);
});

// Hooks for the debug page and the end-to-end tests, which call them through
// serviceWorker.evaluate() (PLAN.md, "Project conventions"). They never send anything
// anywhere.
self.diarioDebug = {
  /**
   * Closes and writes the current activity, then opens a new one for the same tab.
   * Resolves to the session records written.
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

  /** Every stored session, oldest first. */
  allSessions() {
    return db.sessions.orderBy('start').toArray();
  },

  /** Stores the given session records as they are; a record with an existing id replaces it. */
  async seed(sessions) {
    await db.sessions.bulkPut(sessions);
  },

  /** Empties every table of the database. */
  async clearAll() {
    await db.transaction('rw', db.tables, () => Promise.all(db.tables.map((table) => table.clear())));
  },
};

// Message of the debug page's "Salva ora" button (dashboard/debug.js): extension pages
// cannot reach self.diarioDebug, so they ask through runtime messaging, which stays inside
// the extension. Answers { ok, written } with the number of records written.
const DEBUG_FLUSH_MESSAGE = 'debug-flush';

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== DEBUG_FLUSH_MESSAGE) return undefined;
  tracker.flush().then(
    (records) => sendResponse({ ok: true, written: records.length }),
    (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
  );
  // Keeps the channel open for the asynchronous answer.
  return true;
});
