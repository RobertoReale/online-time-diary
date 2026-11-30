import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeUrl,
  domainOf,
  localDay,
  startOfLocalDay,
  nextLocalMidnight,
  isIgnoredUrl,
  extractSearch,
  youtubePageInfo,
  youtubeTitle,
  newId,
  hashString,
} from '../shared/utils.js';

// --- normalizeUrl ---------------------------------------------------------------------

test('normalizeUrl drops utm_* parameters and the #fragment', () => {
  assert.equal(
    normalizeUrl('https://example.com/article?utm_source=news&id=7&utm_medium=mail#x'),
    'https://example.com/article?id=7',
  );
});

test('normalizeUrl drops fbclid, gclid, si, feature and pp', () => {
  assert.equal(
    normalizeUrl('https://example.com/p?fbclid=a&gclid=b&si=c&feature=d&pp=e&keep=1'),
    'https://example.com/p?keep=1',
  );
  assert.equal(normalizeUrl('https://example.com/?fbclid=a'), 'https://example.com/');
});

test('normalizeUrl leaves a URL without tracking parameters as it is', () => {
  const url = 'https://example.com/a%20b?x=1%202&y=%2F';
  assert.equal(normalizeUrl(url), url);
});

test('normalizeUrl keeps only v on a YouTube /watch URL', () => {
  assert.equal(
    normalizeUrl('https://www.youtube.com/watch?v=abc123XYZ_-&t=42s&list=PL1&si=zz#t=3'),
    'https://www.youtube.com/watch?v=abc123XYZ_-',
  );
  assert.equal(
    normalizeUrl('https://m.youtube.com/watch?feature=share&v=abc'),
    'https://m.youtube.com/watch?v=abc',
  );
});

test('normalizeUrl keeps only the id of a /shorts/<id> URL', () => {
  assert.equal(
    normalizeUrl('https://www.youtube.com/shorts/Sh0rtId1?si=track&feature=share#c'),
    'https://www.youtube.com/shorts/Sh0rtId1',
  );
  assert.equal(
    normalizeUrl('https://www.youtube.com/shorts/Sh0rtId1/extra'),
    'https://www.youtube.com/shorts/Sh0rtId1',
  );
});

test('normalizeUrl keeps only q on a Google search', () => {
  assert.equal(
    normalizeUrl('https://www.google.com/search?q=orari+treni&oq=orari&sourceid=chrome&ie=UTF-8'),
    'https://www.google.com/search?q=orari+treni',
  );
  assert.equal(
    normalizeUrl('https://www.google.it/search?client=x&q=meteo#ebo=1'),
    'https://www.google.it/search?q=meteo',
  );
});

test('normalizeUrl with domainOnly returns only https://<host>/', () => {
  assert.equal(
    normalizeUrl('http://bank.example.com/account/123?session=s#top', { domainOnly: true }),
    'https://bank.example.com/',
  );
});

test('normalizeUrl returns a string that is not a URL unchanged', () => {
  assert.equal(normalizeUrl('not a url'), 'not a url');
  assert.equal(normalizeUrl(''), '');
});

// --- domainOf -------------------------------------------------------------------------

test('domainOf strips a leading www. and keeps other subdomains', () => {
  assert.equal(domainOf('https://www.youtube.com/watch?v=a'), 'youtube.com');
  assert.equal(domainOf('https://m.youtube.com/'), 'm.youtube.com');
  assert.equal(domainOf('https://WWW.Example.COM:8080/x'), 'example.com');
  assert.equal(domainOf('https://wwwexample.com/'), 'wwwexample.com');
  assert.equal(domainOf('nonsense'), '');
});

// --- days -----------------------------------------------------------------------------

test('localDay formats the local date as YYYY-MM-DD', () => {
  assert.equal(localDay(new Date(2026, 10, 29, 23, 59).getTime()), '2026-11-29');
  assert.equal(localDay(new Date(2026, 10, 30, 0, 0).getTime()), '2026-11-30');
  assert.equal(localDay(new Date(2026, 0, 5, 0, 0, 0, 1).getTime()), '2026-01-05');
});

test('startOfLocalDay and nextLocalMidnight bound the local day', () => {
  const ms = new Date(2026, 10, 29, 15, 30, 12).getTime();
  assert.equal(startOfLocalDay(ms), new Date(2026, 10, 29).getTime());
  assert.equal(nextLocalMidnight(ms), new Date(2026, 10, 30).getTime());
  // Midnight itself starts its day.
  const midnight = new Date(2026, 10, 30).getTime();
  assert.equal(startOfLocalDay(midnight), midnight);
  assert.equal(nextLocalMidnight(midnight), new Date(2026, 11, 1).getTime());
  // Across a year end.
  assert.equal(nextLocalMidnight(new Date(2026, 11, 31, 23, 59).getTime()),
    new Date(2027, 0, 1).getTime());
});

// --- isIgnoredUrl ---------------------------------------------------------------------

test('isIgnoredUrl ignores Chrome, extension, about: and new-tab pages', () => {
  for (const url of [
    'chrome://settings/',
    'chrome://newtab/',
    'chrome-search://local-ntp/local-ntp.html',
    'chrome-extension://abcdefghijklmnop/dashboard/index.html',
    'about:blank',
    '',
  ]) {
    assert.equal(isIgnoredUrl(url), true, url);
  }
  assert.equal(isIgnoredUrl('https://example.com/'), false);
  assert.equal(isIgnoredUrl('http://chrome.example.com/'), false);
});

test('isIgnoredUrl ignores file:// by default and tracks it when ignoreFile is false', () => {
  assert.equal(isIgnoredUrl('file:///C:/Users/me/notes.html'), true);
  assert.equal(isIgnoredUrl('file:///C:/Users/me/notes.html', { ignoreFile: true }), true);
  assert.equal(isIgnoredUrl('file:///C:/Users/me/notes.html', { ignoreFile: false }), false);
  assert.equal(isIgnoredUrl('chrome://newtab/', { ignoreFile: false }), true);
});

// --- extractSearch --------------------------------------------------------------------

test('extractSearch recognises the five engines', () => {
  assert.deepEqual(extractSearch('https://www.google.com/search?q=orari+treni&oq=x'),
    { engine: 'google', query: 'orari treni' });
  assert.deepEqual(extractSearch('https://www.google.it/search?q=meteo%20bari'),
    { engine: 'google', query: 'meteo bari' });
  assert.deepEqual(extractSearch('https://www.youtube.com/results?search_query=lofi+music'),
    { engine: 'youtube', query: 'lofi music' });
  assert.deepEqual(extractSearch('https://www.bing.com/search?q=ricetta&form=QBLH'),
    { engine: 'bing', query: 'ricetta' });
  assert.deepEqual(extractSearch('https://duckduckgo.com/?q=privacy&ia=web'),
    { engine: 'duckduckgo', query: 'privacy' });
  assert.deepEqual(extractSearch('https://www.ecosia.org/search?method=index&q=alberi'),
    { engine: 'ecosia', query: 'alberi' });
});

test('extractSearch returns null for pages that are not results', () => {
  for (const url of [
    'https://www.google.com/',
    'https://www.google.com/maps?q=bari',
    'https://www.google.com/search?q=',
    'https://www.youtube.com/watch?v=abc',
    'https://www.bing.com/?q=x',
    'https://example.com/search?q=x',
    'https://www.notgoogle.com/search?q=x',
    'not a url',
  ]) {
    assert.equal(extractSearch(url), null, url);
  }
});

// --- youtubePageInfo / youtubeTitle ---------------------------------------------------

test('youtubePageInfo classifies YouTube pages', () => {
  assert.deepEqual(youtubePageInfo('https://www.youtube.com/watch?v=abc&t=5'),
    { kind: 'watch', videoId: 'abc', query: null });
  assert.deepEqual(youtubePageInfo('https://www.youtube.com/shorts/Sh0rt?feature=share'),
    { kind: 'shorts', videoId: 'Sh0rt', query: null });
  assert.deepEqual(youtubePageInfo('https://www.youtube.com/'),
    { kind: 'home', videoId: null, query: null });
  assert.deepEqual(youtubePageInfo('https://www.youtube.com/results?search_query=jazz+piano'),
    { kind: 'search', videoId: null, query: 'jazz piano' });
  for (const url of [
    'https://www.youtube.com/@SomeChannel',
    'https://www.youtube.com/@SomeChannel/videos',
    'https://www.youtube.com/channel/UC123',
    'https://www.youtube.com/c/Name',
    'https://www.youtube.com/user/name',
  ]) {
    assert.deepEqual(youtubePageInfo(url), { kind: 'channel', videoId: null, query: null }, url);
  }
  assert.deepEqual(youtubePageInfo('https://www.youtube.com/feed/subscriptions'),
    { kind: 'other', videoId: null, query: null });
  assert.deepEqual(youtubePageInfo('https://www.youtube.com/watch'),
    { kind: 'other', videoId: null, query: null });
  assert.equal(youtubePageInfo('https://example.com/watch?v=abc'), null);
});

test('youtubeTitle gives exactly "YouTube · home" and "YouTube · ricerca: <testo>"', () => {
  assert.equal(youtubeTitle(youtubePageInfo('https://www.youtube.com/')), 'YouTube · home');
  assert.equal(
    youtubeTitle(youtubePageInfo('https://www.youtube.com/results?search_query=jazz+piano')),
    'YouTube · ricerca: jazz piano',
  );
  assert.equal(youtubeTitle(youtubePageInfo('https://www.youtube.com/@SomeChannel')), null);
  assert.equal(youtubeTitle(youtubePageInfo('https://www.youtube.com/watch?v=abc')), null);
  assert.equal(youtubeTitle(null), null);
});

// --- newId ----------------------------------------------------------------------------

test('newId returns distinct RFC 4122 v4 UUIDs', () => {
  const a = newId();
  const b = newId();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, b);
});

// --- hashString -----------------------------------------------------------------------

test('hashString is stable: fixed inputs keep their fixed hashes (ids built from it never change)', () => {
  // These values are part of the stored data: the Takeout import's ids are `takeout-<hash>`
  // (PLAN.md task M9.3). Changing the function would duplicate every imported session.
  assert.equal(hashString(''), '488bdcb81aee8d83');
  assert.equal(hashString('a'), '501c2ba782c97901');
  assert.equal(hashString('yt-watch|1764460800000|abc123DEF_-'), '102e42f99789d761');
  assert.equal(hashString('search|1764460800000|google:caffè'), '1f69f10d32c9466b');
});

test('hashString gives 16 hex digits, the same for the same text and different for different texts', () => {
  const key = 'page|1764460800000|https://example.com/a';
  assert.match(hashString(key), /^[0-9a-f]{16}$/);
  assert.equal(hashString(key), hashString(`${key}`));
  assert.notEqual(hashString(key), hashString(`${key}b`));
  assert.notEqual(hashString('ab'), hashString('ba'));
  const hashes = new Set();
  for (let i = 0; i < 20000; i++) hashes.add(hashString(`page|${1764460800000 + i}|https://example.com/${i}`));
  assert.equal(hashes.size, 20000);
});
