// background/yt-meta.js (spec B2): the oEmbed lookup with a stubbed request function, the
// metadata merge and the ytSeen rows. Nothing here reaches the network (PLAN.md invariant 6).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  OEMBED_ENDPOINT,
  fillMeta,
  isMetaMissing,
  lookupOEmbed,
  oembedUrl,
  parseOEmbed,
  videoUrl,
  ytSeenEntries,
} from '../background/yt-meta.js';

/** A fetch stand-in that records its calls and answers `status` with `body`. */
function stubFetch({ status = 200, body = {}, fail = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (fail) throw new TypeError('Failed to fetch');
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}

test('the oEmbed URL is exactly the spec\'s, on the allowed endpoint', () => {
  assert.equal(
    oembedUrl('test0000001'),
    'https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=test0000001&format=json',
  );
  assert.ok(oembedUrl('x').startsWith(`${OEMBED_ENDPOINT}?`));
});

test('lookupOEmbed asks oEmbed once, without cookies, and maps title, author_name and author_url', async () => {
  const { fetchImpl, calls } = stubFetch({
    body: { title: ' Video di prova ', author_name: 'Canale di prova', author_url: 'https://www.youtube.com/@canale-test', type: 'video' },
  });
  const meta = await lookupOEmbed('test0000001', { fetchImpl });
  assert.deepEqual(meta, {
    title: 'Video di prova',
    channel: 'Canale di prova',
    channelUrl: 'https://www.youtube.com/@canale-test',
  });
  assert.deepEqual(calls, [{ url: oembedUrl('test0000001'), init: { credentials: 'omit' } }]);
});

test('lookupOEmbed resolves to null on an error answer, a failed request, an unusable body or a bad id', async () => {
  assert.equal(await lookupOEmbed('test0000001', stubFetch({ status: 404 })), null);
  assert.equal(await lookupOEmbed('test0000001', stubFetch({ status: 401 })), null);
  assert.equal(await lookupOEmbed('test0000001', stubFetch({ fail: true })), null);
  assert.equal(await lookupOEmbed('test0000001', stubFetch({ body: { type: 'video' } })), null);
  const bad = stubFetch();
  assert.equal(await lookupOEmbed('../x?y', bad), null);
  assert.equal(bad.calls.length, 0, 'an invalid id is never sent');
});

test('parseOEmbed keeps what it can read', () => {
  assert.deepEqual(parseOEmbed({ author_name: 'Solo canale' }), { title: null, channel: 'Solo canale', channelUrl: null });
  assert.equal(parseOEmbed(null), null);
});

test('isMetaMissing and fillMeta: oEmbed only fills the gaps, never replaces what the page said', () => {
  assert.equal(isMetaMissing({ title: 'T', channel: 'C' }), false);
  assert.equal(isMetaMissing({ title: 'T', channel: null }), true);
  assert.equal(isMetaMissing({ title: null, channel: 'C' }), true);
  assert.deepEqual(
    fillMeta({ title: 'Dalla pagina', channel: null, channelUrl: null }, { title: 'Da oEmbed', channel: 'C', channelUrl: 'https://u' }),
    { title: 'Dalla pagina', channel: 'C', channelUrl: 'https://u' },
  );
  assert.deepEqual(fillMeta({ title: 'T', channel: 'C', channelUrl: null }, null), { title: 'T', channel: 'C', channelUrl: null });
});

test('videoUrl gives the canonical page of a video or a Short', () => {
  assert.equal(videoUrl('abc', false), 'https://www.youtube.com/watch?v=abc');
  assert.equal(videoUrl('abc', true), 'https://www.youtube.com/shorts/abc');
});

test('ytSeenEntries gives one <videoId>|<day> row per video and day, and none for tab sessions', () => {
  const records = [
    { day: '2026-11-29', yt: { videoId: 'abc' } },
    { day: '2026-11-29', yt: { videoId: 'abc' } },
    { day: '2026-11-30', yt: { videoId: 'abc' } },
    { day: '2026-11-29', yt: null },
    { day: '2026-11-29', yt: { videoId: 'def' } },
  ];
  assert.deepEqual(ytSeenEntries(records), [
    { key: 'abc|2026-11-29', videoId: 'abc', day: '2026-11-29' },
    { key: 'abc|2026-11-30', videoId: 'abc', day: '2026-11-30' },
    { key: 'def|2026-11-29', videoId: 'def', day: '2026-11-29' },
  ]);
});
