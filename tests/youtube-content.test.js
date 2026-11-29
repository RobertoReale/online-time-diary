// The pure core of content/youtube.js (spec B2), loaded with vm by
// tests/helpers/load-content-script.js. The browser side of the fixture page is exercised
// by the e2e tests from task M2.2 on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadContentScript } from './helpers/load-content-script.js';

const script = loadContentScript();

// --- videoIdFromUrl --------------------------------------------------------------------

test('videoIdFromUrl reads the v parameter of /watch', () => {
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/watch?v=test0000001'), 'test0000001');
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/watch?list=PL1&v=abc-DEF_123&t=42s'), 'abc-DEF_123');
});

test('videoIdFromUrl reads the id of /shorts/<id>', () => {
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/shorts/short000001'), 'short000001');
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/shorts/short000001/?feature=share'), 'short000001');
});

test('videoIdFromUrl is null for pages that are not a video', () => {
  for (const href of [
    'https://www.youtube.com/',
    'https://www.youtube.com/results?search_query=ricetta',
    'https://www.youtube.com/@canale-test',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=',
    'https://www.youtube.com/shorts/',
    'https://www.youtube.com/watch/abc?v=x',
    'non è un indirizzo',
  ]) {
    assert.equal(script.videoIdFromUrl(href), null, href);
  }
});

// --- readMetadata ----------------------------------------------------------------------

/** An element with the text and href it would have in the page. */
function fakeElement(textContent, href) {
  return {
    textContent,
    href,
    getAttribute: (name) => (name === 'href' ? href ?? null : null),
  };
}

/** A document with `title` and the elements answered by querySelector, by selector. */
function fakeDocument(title, elements = {}) {
  return { title, querySelector: (selector) => elements[selector] ?? null };
}

const TITLE_SELECTOR = 'ytd-watch-metadata h1';
const CHANNEL_SELECTOR = 'ytd-watch-metadata ytd-channel-name a';

test('readMetadata takes title and channel from the ytd-watch-metadata DOM first', () => {
  const doc = fakeDocument('Titolo vecchio - YouTube', {
    [TITLE_SELECTOR]: fakeElement('\n    Video di prova\n  '),
    [CHANNEL_SELECTOR]: fakeElement(' Canale di prova ', 'https://www.youtube.com/@canale-test'),
  });
  assert.deepEqual({ ...script.readMetadata(doc) }, {
    title: 'Video di prova',
    channel: 'Canale di prova',
    channelUrl: 'https://www.youtube.com/@canale-test',
  });
});

test('readMetadata falls back to document.title without " - YouTube"', () => {
  const doc = fakeDocument('Video di prova - YouTube');
  assert.deepEqual({ ...script.readMetadata(doc) }, { title: 'Video di prova', channel: null, channelUrl: null });
});

test('readMetadata uses the title fallback when the DOM heading is still empty', () => {
  const doc = fakeDocument('Video di prova - YouTube', { [TITLE_SELECTOR]: fakeElement('   ') });
  assert.equal(script.readMetadata(doc).title, 'Video di prova');
});

test('readMetadata gives null when neither the DOM nor document.title has a title', () => {
  assert.equal(script.readMetadata(fakeDocument('YouTube')).title, null);
  assert.equal(script.readMetadata(fakeDocument('')).title, null);
});

// --- computeMode -----------------------------------------------------------------------

test("computeMode is 'foreground' only when the tab is visible and focused", () => {
  assert.equal(script.computeMode('visible', true), 'foreground');
  assert.equal(script.computeMode('visible', false), 'background_audio');
  assert.equal(script.computeMode('hidden', true), 'background_audio');
  assert.equal(script.computeMode('hidden', false), 'background_audio');
});

// --- createWatchCounter ----------------------------------------------------------------

/** Local time on 29 November 2026 plus `seconds` (PLAN.md section 1). */
function at(seconds) {
  return new Date(2026, 10, 29, 21, 0, seconds).getTime();
}

const PLAYING = { playing: true, ended: false, ad: false };

test('the watch counter adds the real elapsed time while the video plays', () => {
  const counter = script.createWatchCounter();
  for (let second = 0; second <= 10; second += 1) counter.tick(at(second), { ...PLAYING, currentTime: second });
  assert.equal(counter.watchedSec, 10);
  assert.equal(counter.maxPositionSec, 10);
});

test('the watch counter adds nothing while paused or ended, and resumes after', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: 0 });
  counter.tick(at(5), { ...PLAYING, currentTime: 5 });
  assert.equal(counter.tick(at(6), { ...PLAYING, playing: false, currentTime: 5 }), 0);
  assert.equal(counter.tick(at(15), { ...PLAYING, playing: false, currentTime: 5 }), 0);
  assert.equal(counter.watchedSec, 5);
  counter.tick(at(16), { ...PLAYING, currentTime: 5 });
  assert.equal(counter.tick(at(18), { ...PLAYING, currentTime: 7 }), 2);
  assert.equal(counter.tick(at(19), { ...PLAYING, ended: true, currentTime: 7 }), 0);
  assert.equal(counter.watchedSec, 7);
});

test('ticks during an ad add nothing to watchedSec and do not move maxPositionSec', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: 30 });
  counter.tick(at(1), { ...PLAYING, currentTime: 31 });
  const before = counter.watchedSec;
  // The ad plays in the same <video>: its currentTime is the ad's own.
  for (let second = 2; second <= 7; second += 1) {
    assert.equal(counter.tick(at(second), { ...PLAYING, ad: true, currentTime: second - 2 }), 0);
  }
  assert.equal(counter.watchedSec, before);
  assert.equal(counter.maxPositionSec, 31);
  counter.tick(at(8), { ...PLAYING, currentTime: 31 });
  counter.tick(at(9), { ...PLAYING, currentTime: 32 });
  assert.equal(counter.watchedSec, before + 1);
  assert.equal(counter.maxPositionSec, 32);
});

test('an ad at the start does not set the starting position', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, ad: true, currentTime: 14 });
  counter.tick(at(1), { ...PLAYING, currentTime: 0 });
  counter.tick(at(2), { ...PLAYING, currentTime: 1 });
  assert.equal(counter.maxPositionSec, 1);
  assert.equal(counter.watchedSec, 1);
});

test('a 10 s seek does not move maxPositionSec by more than 3 s per tick', () => {
  const counter = script.createWatchCounter();
  for (let second = 0; second <= 20; second += 1) counter.tick(at(second), { ...PLAYING, currentTime: second });
  assert.equal(counter.maxPositionSec, 20);
  // Seek from 20 s to 30 s, then keep playing from there.
  let previous = counter.maxPositionSec;
  for (let second = 21; second <= 30; second += 1) {
    counter.tick(at(second), { ...PLAYING, currentTime: second + 9 });
    assert.ok(counter.maxPositionSec - previous <= 3, `tick ${second}: ${previous} -> ${counter.maxPositionSec}`);
    previous = counter.maxPositionSec;
  }
  assert.equal(counter.maxPositionSec, 20);
  // Real time still counts while the seeked video plays: only the position is ignored.
  assert.equal(counter.watchedSec, 30);
});

test('maxPositionSec follows steps of up to 3 s (fast playback) and ignores seeks back', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: 100 });
  counter.tick(at(1), { ...PLAYING, currentTime: 102 });
  counter.tick(at(2), { ...PLAYING, currentTime: 105 });
  assert.equal(counter.maxPositionSec, 105);
  counter.tick(at(3), { ...PLAYING, currentTime: 40 });
  counter.tick(at(4), { ...PLAYING, currentTime: 41 });
  assert.equal(counter.maxPositionSec, 105);
});

test('the watch counter ignores a currentTime that is not a number yet', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: Number.NaN });
  counter.tick(at(1), { ...PLAYING, currentTime: 0 });
  counter.tick(at(2), { ...PLAYING, currentTime: 1 });
  assert.equal(counter.maxPositionSec, 1);
  assert.equal(counter.watchedSec, 2);
});

// --- Start-up and fixture --------------------------------------------------------------

test('the start-up is guarded by chrome.runtime.id, so loading without it is harmless', () => {
  assert.doesNotThrow(() => loadContentScript());
  assert.doesNotThrow(() => loadContentScript({ chrome: {} }));
  assert.doesNotThrow(() => loadContentScript({ chrome: { runtime: { id: 'diario-test' } } }));
  assert.match(readFileSync(new URL('../content/youtube.js', import.meta.url), 'utf8'), /if \(globalThis\.chrome\?\.runtime\?\.id\) start\(\);/);
});

test('the fake YouTube page has the structure the content script reads', () => {
  const html = readFileSync(new URL('./fixtures/youtube-watch.html', import.meta.url), 'utf8');
  assert.match(html, /<title>Video di prova - YouTube<\/title>/);
  assert.match(html, /<div id="movie_player"[^>]*>\s*<video class="html5-main-video"/);
  assert.match(html, /<ytd-watch-metadata>[\s\S]*<h1>[\s\S]*<\/h1>[\s\S]*<ytd-channel-name>\s*<a href="\/@canale-test">/);
  assert.doesNotMatch(html, /<button/i, 'the test hook is window.__fixture, not buttons');
  assert.doesNotMatch(html, /\bsrc="https?:/, 'the page loads nothing from the network');
});
