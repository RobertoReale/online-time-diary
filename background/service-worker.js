// Service worker entry (Manifest V3, module). Chrome stops it after about 30 s idle and
// starts it again on the next event, so it keeps no important state only in memory
// (PLAN.md invariant 4). It logs nothing when everything works.

import { db } from './db.js';

// Open the database at start-up, so that a broken schema shows up at once among the
// extension's errors instead of at the first write.
db.open().catch((error) => {
  console.error('Diario Attività: impossibile aprire il database.', error);
});

// Hooks for the debug page and the end-to-end tests, which call them through
// serviceWorker.evaluate() (PLAN.md, "Project conventions"). They never send anything
// anywhere.
self.diarioDebug = {
  /** Closes and writes the current activity. There is none until the tracker (M1.3). */
  async flush() {},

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
