// The Google Takeout import (PLAN.md task M9.3) through the real `takeout-import` message,
// the real database, write filter and classifier. The rules themselves are covered in node
// by tests/takeout-import.test.js; here the events are built as shared/takeout.js gives them.

import { test, expect } from './harness.js';

const MIN = 60 * 1000;

function localDayOf(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local time `days` days before today, at `hours`:`minutes`. */
function daysAgo(days, hours, minutes) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hours, minutes).getTime();
}

function watch(videoId, time, music = false) {
  return {
    kind: 'yt-watch',
    time,
    videoId,
    title: `Video inventato ${videoId}`,
    channel: 'Canale inventato',
    channelUrl: null,
    music,
    sourceKey: `yt-watch|${time}|${videoId}`,
  };
}

function search(engine, query, time) {
  return { kind: 'search', engine, query, time, sourceKey: `search|${time}|${engine}:${query}` };
}

function visited(url, time, title) {
  return { kind: 'page', time, url, title, sourceKey: `page|${time}|${url}` };
}

test('a Takeout import adds the past, makes a phone video exact, and importing again changes nothing', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const extensionPage = await context.newPage();
  await extensionPage.goto(`chrome-extension://${extensionId}/manifest.json`);
  // The install has loaded the default rules: the import classifies with them.
  await expect
    .poll(() =>
      extensionPage.evaluate(async () => {
        const { db } = await import(new URL('/background/db.js', location.href).href);
        return db.rules.count();
      }),
    )
    .toBeGreaterThan(0);

  // A phone video the YouTube history page recorded yesterday, dated by day only (noon).
  const phoneStart = daysAgo(1, 12, 0);
  const account = {
    id: `yt-vidPhone-${localDayOf(phoneStart)}`,
    start: phoneStart,
    end: phoneStart + 10 * MIN,
    durationSec: 600,
    day: localDayOf(phoneStart),
    device: 'phone',
    source: 'yt_account',
    url: 'https://www.youtube.com/watch?v=vidPhone',
    domain: 'youtube.com',
    title: 'Video inventato del telefono',
    mode: 'foreground',
    timePrecision: 'day',
    estimated: true,
    category: 'intrattenimento',
    categorySource: 'rule',
    yt: { videoId: 'vidPhone', channel: 'Canale inventato', channelUrl: null, isShort: false, videoDurationSec: 600, watchedSec: null, maxPositionSec: null },
    search: null,
    updatedAt: phoneStart,
  };
  await serviceWorker.evaluate((session) => self.diarioDebug.seed([session]), account);
  // Live recording "began" three days ago at noon.
  await serviceWorker.evaluate((at) => self.diarioDebug.setTrackingStartedAt(at), daysAgo(3, 12, 0));

  const exactStart = daysAgo(1, 8, 15);
  const missedStart = daysAgo(2, 21, 0);
  const events = [
    visited('https://site-a.test/takeout-old', daysAgo(10, 9, 0), 'Pagina di dieci giorni fa'),
    watch('vidMusic', daysAgo(10, 10, 0), true),
    search('google', 'teiere inventate', daysAgo(10, 11, 0)),
    watch('vidPhone', exactStart),
    watch('vidMissed', missedStart),
    search('google', 'ricerca registrata dal vivo', daysAgo(1, 9, 0)),
  ];

  await extensionPage.evaluate(() => {
    window.progressStates = [];
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'takeout-import-progress') window.progressStates.push(message.state);
    });
  });
  const send = (list) => extensionPage.evaluate((items) => chrome.runtime.sendMessage({ type: 'takeout-import', events: items }), list);

  const first = await send(events);
  expect(first).toMatchObject({ ok: true, state: 'done', added: 4, updated: 1 });
  expect(first.skipped).toMatchObject({ live: 1, recorded: 0, imported: 0, filtered: 0 });
  await expect.poll(() => extensionPage.evaluate(() => window.progressStates)).toContain('done');
  const states = await extensionPage.evaluate(() => window.progressStates);
  expect([...new Set(states)]).toEqual(['planning', 'writing', 'summaries', 'done']);

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  const imported = sessions.filter((session) => session.source === 'takeout');
  expect(imported).toHaveLength(4);
  for (const session of imported) expect(session.id).toMatch(/^takeout-[0-9a-f]{16}$/);
  const byUrl = new Map(imported.map((session) => [session.url, session]));
  // An hour before the next event of the same series: 5 min for a page, 20 for a video.
  expect(byUrl.get('https://site-a.test/takeout-old')).toMatchObject({ device: 'unknown', durationSec: 300 });
  expect(byUrl.get('https://music.youtube.com/watch?v=vidMusic')).toMatchObject({ device: 'unknown', durationSec: 1200, category: 'musica e podcast' });
  expect(byUrl.get('https://www.google.com/search?q=teiere+inventate')).toMatchObject({ device: 'unknown', durationSec: 0 });
  expect(byUrl.get('https://www.youtube.com/watch?v=vidMissed')).toMatchObject({ device: 'phone', durationSec: 1200 });

  // The phone video keeps everything but its times, now exact (PLAN.md invariant 13).
  const exact = sessions.find((session) => session.id === account.id);
  expect(exact).toEqual({ ...account, start: exactStart, end: exactStart + 10 * MIN, timePrecision: 'exact' });

  // The summaries of the touched days were recomputed.
  const phoneSummary = await serviceWorker.evaluate((day) => self.diarioDebug.summary(day), account.day);
  expect(phoneSummary.byHour[8]).toBe(600);
  expect(phoneSummary.byHour[12]).toBe(0);
  const missedSummary = await serviceWorker.evaluate((day) => self.diarioDebug.summary(day), localDayOf(missedStart));
  expect(missedSummary.totalSec).toBe(1200);

  const second = await send(events);
  expect(second).toMatchObject({ ok: true, state: 'done', added: 0, updated: 0 });
  expect(second.skipped).toMatchObject({ imported: 4, recorded: 1, live: 1 });
  expect(await serviceWorker.evaluate(() => self.diarioDebug.allSessions())).toEqual(sessions);
});
