import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PRIVACY_SETTINGS,
  applyPrivacy,
  domainMatches,
  normalizeDomainEntry,
  normalizePrivacySettings,
  parseDomainList,
  privacyRule,
} from '../shared/privacy.js';

function session(fields = {}) {
  return {
    id: 's1',
    start: new Date(2026, 10, 29, 10, 0).getTime(),
    end: new Date(2026, 10, 29, 10, 5).getTime(),
    durationSec: 300,
    day: '2026-11-29',
    device: 'pc',
    source: 'tab',
    url: 'https://www.site-b.test/conto/movimenti?mese=11',
    domain: 'site-b.test',
    title: 'Movimenti del conto',
    mode: 'foreground',
    category: 'non classificato',
    categorySource: 'default',
    yt: null,
    search: null,
    ...fields,
  };
}

function settings(fields = {}) {
  return normalizePrivacySettings({ ...DEFAULT_PRIVACY_SETTINGS, ...fields });
}

// --- applyPrivacy -----------------------------------------------------------------------

test('applyPrivacy drops a blacklisted domain', () => {
  assert.equal(applyPrivacy(session(), settings({ blacklist: ['site-b.test'] })), null);
});

test('applyPrivacy drops the subdomains of a blacklisted domain, not look-alike domains', () => {
  const rules = settings({ blacklist: ['site-b.test'] });
  assert.equal(applyPrivacy(session({ url: 'https://mail.site-b.test/', domain: 'mail.site-b.test' }), rules), null);
  assert.equal(applyPrivacy(session({ url: 'https://a.b.site-b.test/x', domain: 'a.b.site-b.test' }), rules), null);
  const lookAlike = session({ url: 'https://notsite-b.test/x', domain: 'notsite-b.test' });
  assert.deepEqual(applyPrivacy(lookAlike, rules), lookAlike);
});

test('applyPrivacy judges by the stored domain when the url names no host', () => {
  assert.equal(applyPrivacy(session({ url: '' }), settings({ blacklist: ['site-b.test'] })), null);
});

test('applyPrivacy keeps only the domain of a "solo dominio" site: no path, title, search or video fields', () => {
  const kept = applyPrivacy(session(), settings({ domainOnly: ['site-b.test'] }));
  assert.equal(kept.url, 'https://www.site-b.test/');
  assert.equal(kept.title, '');
  assert.equal(kept.search, null);
  assert.equal(kept.yt, null);
  // Everything else is the session's own.
  assert.equal(kept.domain, 'site-b.test');
  assert.equal(kept.durationSec, 300);
  assert.equal(kept.id, 's1');
  assert.equal(kept.day, '2026-11-29');
});

test('applyPrivacy strips the search and the video of a "solo dominio" Google or YouTube', () => {
  const search = session({
    url: 'https://www.google.com/search?q=analisi+del+sangue',
    domain: 'google.com',
    title: 'analisi del sangue - Cerca con Google',
    search: { engine: 'google', query: 'analisi del sangue' },
  });
  const strippedSearch = applyPrivacy(search, settings({ domainOnly: ['google.com'] }));
  assert.equal(strippedSearch.url, 'https://www.google.com/');
  assert.equal(strippedSearch.search, null);
  assert.ok(!JSON.stringify(strippedSearch).includes('sangue'));

  const video = session({
    source: 'youtube',
    url: 'https://www.youtube.com/watch?v=abcdefghijk',
    domain: 'youtube.com',
    title: 'Un video',
    yt: { videoId: 'abcdefghijk', channel: 'Un canale', channelUrl: 'https://www.youtube.com/@canale', isShort: false, watchedSec: 60 },
  });
  const strippedVideo = applyPrivacy(video, settings({ domainOnly: ['youtube.com'] }));
  assert.equal(strippedVideo.url, 'https://www.youtube.com/');
  assert.equal(strippedVideo.yt, null);
  assert.ok(!JSON.stringify(strippedVideo).includes('abcdefghijk'));
  assert.ok(!JSON.stringify(strippedVideo).includes('canale'));
});

test('applyPrivacy: the blacklist wins over the "solo dominio" list', () => {
  assert.equal(applyPrivacy(session(), settings({ blacklist: ['site-b.test'], domainOnly: ['site-b.test'] })), null);
});

test('applyPrivacy returns any other session unchanged', () => {
  const other = session({ url: 'https://site-a.test/pagina', domain: 'site-a.test', title: 'Sito A' });
  assert.equal(applyPrivacy(other, settings({ blacklist: ['site-b.test'], domainOnly: ['site-c.test'] })), other);
  assert.equal(applyPrivacy(other), other);
});

test('applyPrivacy drops file:// pages unless they are tracked', () => {
  const file = session({ url: 'file:///C:/Users/documento.html', domain: '', title: 'documento.html' });
  assert.equal(applyPrivacy(file, settings()), null);
  assert.equal(applyPrivacy(file, settings({ trackFile: true })), file);
});

test('applyPrivacy does not change the session it is given', () => {
  const original = session();
  const copy = structuredClone(original);
  applyPrivacy(original, settings({ domainOnly: ['site-b.test'] }));
  assert.deepEqual(original, copy);
});

// --- Lists and settings -----------------------------------------------------------------

test('normalizeDomainEntry keeps the bare host of what the owner typed', () => {
  assert.equal(normalizeDomainEntry('  https://www.Site-B.test/pagina?x=1 '), 'site-b.test');
  assert.equal(normalizeDomainEntry('*.banca.it'), 'banca.it');
  assert.equal(normalizeDomainEntry('.salute.it.'), 'salute.it');
  assert.equal(normalizeDomainEntry('example.com:8080'), 'example.com');
  assert.equal(normalizeDomainEntry('non è un dominio'), '');
  assert.equal(normalizeDomainEntry(''), '');
});

test('parseDomainList splits on lines, commas and spaces, and drops empties and repeats', () => {
  assert.deepEqual(parseDomainList('site-b.test\n\nwww.site-b.test, banca.it ; salute.it\r\n'), [
    'site-b.test',
    'banca.it',
    'salute.it',
  ]);
  assert.deepEqual(parseDomainList(['A.test', 'a.test']), ['a.test']);
});

test('normalizePrivacySettings fills the defaults: empty lists, file:// off, 3 s', () => {
  assert.deepEqual(normalizePrivacySettings(undefined), {
    blacklist: [],
    domainOnly: [],
    trackFile: false,
    minSessionSec: 3,
  });
  assert.equal(normalizePrivacySettings({ minSessionSec: 'tre' }).minSessionSec, 3);
  assert.equal(normalizePrivacySettings({ minSessionSec: -1 }).minSessionSec, 3);
  assert.equal(normalizePrivacySettings({ minSessionSec: '' }).minSessionSec, 3);
  assert.equal(normalizePrivacySettings({ minSessionSec: 0 }).minSessionSec, 0);
  assert.equal(normalizePrivacySettings({ minSessionSec: 10 }).minSessionSec, 10);
  assert.equal(normalizePrivacySettings({ trackFile: 'yes' }).trackFile, false);
  assert.deepEqual(normalizePrivacySettings({ blacklist: ['https://Site-B.test/'] }).blacklist, ['site-b.test']);
});

test('privacyRule and domainMatches', () => {
  const rules = settings({ blacklist: ['site-b.test'], domainOnly: ['site-c.test'] });
  assert.equal(privacyRule('https://site-b.test/', rules), 'blacklist');
  assert.equal(privacyRule('https://x.site-c.test/a', rules), 'domainOnly');
  assert.equal(privacyRule('https://site-a.test/', rules), null);
  assert.equal(privacyRule('not a url', rules), null);
  assert.equal(domainMatches('a.site-b.test', 'site-b.test'), true);
  assert.equal(domainMatches('xsite-b.test', 'site-b.test'), false);
});
