// background/db.js helpers and the service worker's diarioDebug hooks work on one and
// the same database: extension pages and the service worker share the
// chrome-extension:// origin (spec, "Architettura della versione base").

import { test, expect } from './harness.js';

const DAY = '2026-11-29';

/** A session record shaped as in the spec's "Record di una sessione". */
function session(id, hour, minute) {
  const start = new Date(2026, 10, 29, hour, minute).getTime();
  return {
    id,
    start,
    end: start + 60_000,
    durationSec: 60,
    day: DAY,
    device: 'pc',
    source: 'tab',
    url: `https://${id}.test/`,
    domain: `${id}.test`,
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'altro',
    categorySource: 'default',
    yt: null,
    updatedAt: start + 60_000,
  };
}

test('db.js helpers and diarioDebug read and write the same database', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const a = session('site-a', 9, 0);
  const b = session('site-b', 10, 0);
  const c = session('site-c', 11, 0);
  const d = session('site-d', 8, 0);

  // Any extension-origin document will do: import() there loads background/db.js inside
  // the extension, as the dashboard will.
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  const helpers = await page.evaluate(async ({ a, b, c }) => {
    const { putSession, getSessionsBetween, getMeta, setMeta } = await import(
      new URL('/background/db.js', location.href).href
    );
    await putSession(c);
    await putSession(a);
    await putSession(b);
    await putSession({ ...a, title: 'Pagina site-a, aggiornata' });
    await setMeta('lastSync', { at: 42 });
    await setMeta('schema', 1);
    await setMeta('schema', 2);
    return {
      between: (await getSessionsBetween(a.start, c.start)).map((s) => [s.id, s.title]),
      lastSync: await getMeta('lastSync'),
      schema: await getMeta('schema'),
      missing: await getMeta('missing'),
    };
  }, { a, b, c });

  expect(helpers).toEqual({
    // Half-open [start, end): the session starting exactly at the end bound is left out.
    between: [
      ['site-a', 'Pagina site-a, aggiornata'],
      ['site-b', 'Pagina site-b'],
    ],
    lastSync: { at: 42 },
    schema: 2,
    missing: undefined,
  });

  const debug = (name, ...args) =>
    serviceWorker.evaluate(([name, args]) => self.diarioDebug[name](...args), [name, args]);

  const ids = (sessions) => sessions.map((s) => s.id);
  expect(ids(await debug('allSessions'))).toEqual(['site-a', 'site-b', 'site-c']);

  await debug('seed', [d, { ...b, title: 'Pagina site-b, da seed' }]);
  const seeded = await debug('allSessions');
  expect(ids(seeded)).toEqual(['site-d', 'site-a', 'site-b', 'site-c']);
  expect(seeded.find((s) => s.id === 'site-b')).toEqual({ ...b, title: 'Pagina site-b, da seed' });

  // The active tab is this extension page, which the tracker ignores: flush writes nothing.
  expect(await debug('flush')).toEqual([]);
  expect(ids(await debug('allSessions'))).toEqual(['site-d', 'site-a', 'site-b', 'site-c']);

  await debug('clearAll');
  expect(await debug('allSessions')).toEqual([]);
  const metaAfterClear = await page.evaluate(async () => {
    const { getMeta } = await import(new URL('/background/db.js', location.href).href);
    return [await getMeta('lastSync'), await getMeta('schema')];
  });
  expect(metaAfterClear).toEqual([undefined, undefined]);
});
