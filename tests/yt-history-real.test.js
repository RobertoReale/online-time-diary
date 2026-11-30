// background/yt-history-sync.js on the owner's real history page (PLAN.md task M6.5):
// tests/fixtures/private/feed-history-real.html, saved by the owner with Chrome (Ctrl+S,
// "Pagina web, solo HTML") and never committed (PLAN.md invariant 7). On a clone without it
// every test here is skipped, so the gates stay green. The checks are about structure only:
// no title, channel or URL of the page is written here, and no failure message prints one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

import { collectVideos, extractInitialData, isSignInPage, readHistoryPage } from '../background/yt-history-sync.js';
import { localDay } from '../shared/utils.js';

const FILE = new URL('./fixtures/private/feed-history-real.html', import.meta.url);
const PRESENT = existsSync(FILE);
const SKIP = PRESENT ? false : "tests/fixtures/private/feed-history-real.html is absent (the owner's page, never committed)";
const HTML = PRESENT ? readFileSync(FILE, 'utf8') : '';
const HISTORY_URL = 'https://www.youtube.com/feed/history';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * When YouTube made the page: `TIME_CREATED_MS` in its ytcfg, else the file's modification
 * time (Chrome writes the file as it saves it). The section headers ("Today", "Yesterday", a
 * weekday name) are relative to that moment, so the page is read at it, not at the time the
 * test runs: read a few days later, a weekday name would point to a different week.
 */
function savedAt() {
  const created = /"TIME_CREATED_MS"\s*:\s*(\d{13})\b/.exec(HTML);
  return created ? Number(created[1]) : statSync(FILE).mtimeMs;
}

/** The page's videos, in document order, read at the time it was saved. */
function realVideos() {
  const data = extractInitialData(HTML);
  assert.ok(data !== null, 'the page has no ytInitialData object');
  return collectVideos(data, savedAt());
}

test('real page: ytInitialData holds at least one video, and the read gives no reason', { skip: SKIP }, () => {
  const videos = realVideos();
  assert.ok(videos.length >= 1, 'no video found on the page');
  const page = readHistoryPage(HTML, { url: HISTORY_URL, now: savedAt() });
  assert.equal(page.reason, null);
  assert.equal(page.videos.length, videos.length);
});

test('real page: every video has an 11-character videoId, a non-empty title and a day not after today', { skip: SKIP }, () => {
  const today = localDay(Date.now());
  const savedDay = localDay(savedAt());
  assert.ok(savedDay <= today, `the page was saved on ${savedDay}, after today ${today}`);
  realVideos().forEach((video, index) => {
    assert.ok(typeof video.videoId === 'string' && VIDEO_ID.test(video.videoId), `video ${index}: the videoId is not 11 characters`);
    assert.ok(typeof video.title === 'string' && video.title.trim() !== '', `video ${index}: empty title`);
    assert.ok(typeof video.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(video.day), `video ${index}: no day (${video.day})`);
    assert.ok(video.day <= savedDay && video.day <= today, `video ${index}: day ${video.day} is after ${savedDay}`);
  });
});

test('real page: the days never increase in document order', { skip: SKIP }, () => {
  const days = realVideos().map((video) => video.day);
  for (let i = 1; i < days.length; i += 1) {
    assert.ok(days[i] <= days[i - 1], `video ${i}: day ${days[i]} comes after ${days[i - 1]} in document order`);
  }
});

test('real page: a signed-in history page is not taken for a sign-in prompt', { skip: SKIP }, () => {
  // Every YouTube page carries the sign-in address in its ytcfg (SIGNIN_URL); the owner's is signed in.
  assert.equal(isSignInPage(HTML, HISTORY_URL), false);
});
