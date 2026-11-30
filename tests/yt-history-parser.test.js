// background/yt-history-sync.js, pure part (spec B3b, "Lettura della pagina"): the
// ytInitialData of the history page, the generic walk that finds its videos and the
// section headers turned into days. The page is the hand-built
// tests/fixtures/feed-history-synthetic.html; nothing here reaches the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { collectVideos, extractInitialData, headerToDay } from '../background/yt-history-sync.js';

const FIXTURE = readFileSync(new URL('./fixtures/feed-history-synthetic.html', import.meta.url), 'utf8');

/** The fixture's headers are read on Monday 30 November 2026, in the afternoon. */
const NOW = new Date(2026, 10, 30, 15, 0).getTime();

/** Noon, local time, of a day: the clock for headerToDay. */
function on(year, month, day) {
  return new Date(year, month - 1, day, 12, 0).getTime();
}

/** One expected video of the fixture. */
function video(videoId, title, day, { channel = null, durationSec = null, isShort = false } = {}) {
  return { videoId, title, channel, durationSec, isShort, day };
}

/** A section of the history page, its header after its contents as on the real page. */
function section(header, contents, { headerFirst = false } = {}) {
  const headerValue = { itemSectionHeaderRenderer: { title: { runs: [{ text: header }] } } };
  return {
    itemSectionRenderer: headerFirst
      ? { header: headerValue, contents, trackingParams: 'eA==' }
      : { contents, trackingParams: 'eA==', header: headerValue },
  };
}

/** A videoRenderer item with only an id and a title. */
function plainVideo(videoId, title) {
  return { videoRenderer: { videoId, title: { runs: [{ text: title }] }, navigationEndpoint: { watchEndpoint: { videoId } } } };
}

/** The data of a page made of `sections`, wrapped as the real page wraps them. */
function page(sections) {
  return {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: sections } } } }],
      },
    },
  };
}

const ids = (videos) => videos.map((v) => v.videoId);
const days = (videos) => videos.map((v) => v.day);

test('the synthetic page holds the four item kinds of the spec under at least three headers', () => {
  for (const kind of ['videoRenderer', 'lockupViewModel', 'reelItemRenderer', 'shortsLockupViewModel']) {
    assert.ok(FIXTURE.includes(`"${kind}"`), `${kind} missing from the fixture`);
  }
  assert.ok((FIXTURE.match(/"itemSectionHeaderRenderer"/g) ?? []).length >= 3);
});

test('extractInitialData returns the object assigned to ytInitialData in the page', () => {
  const data = extractInitialData(FIXTURE);
  assert.ok(data && typeof data === 'object');
  assert.ok(data.contents.twoColumnBrowseResultsRenderer);
  // A title holding "};" and escaped quotes does not end the JSON early.
  const first = data.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents[0];
  assert.equal(first.itemSectionRenderer.contents[0].videoRenderer.title.runs[0].text, 'Lezione 3: graffe }; e virgolette "doppie"');
});

test('extractInitialData reads minified pages and the window["ytInitialData"] form', () => {
  assert.deepEqual(extractInitialData('<script>var ytInitialData={"a":{"b":"x}y"}};var z=1;</script>'), { a: { b: 'x}y' } });
  assert.deepEqual(extractInitialData('<script>window["ytInitialData"] = {"a":[1,{"b":2}]};</script>'), { a: [1, { b: 2 }] });
});

test('extractInitialData skips a mention or a broken assignment and takes the next real one', () => {
  const html =
    '<script>if (window.ytInitialData) {}</script>' +
    '<script>var ytInitialData = {"broken": };</script>' +
    '<script>var ytInitialData = {"ok": true};</script>';
  assert.deepEqual(extractInitialData(html), { ok: true });
});

test('extractInitialData returns null when the page has no usable ytInitialData', () => {
  assert.equal(extractInitialData('<html><body>Accedi a YouTube</body></html>'), null);
  assert.equal(extractInitialData('<script>var ytInitialData = {"a": 1</script>'), null);
  assert.equal(extractInitialData('<script>var ytInitialData = "text";</script>'), null);
  assert.equal(extractInitialData('<script>var ytInitialData = [1, 2];</script>'), null);
  assert.equal(extractInitialData(''), null);
  assert.equal(extractInitialData(null), null);
  assert.equal(extractInitialData(undefined), null);
});

test('collectVideos finds every video of the synthetic page, in document order, with its day', () => {
  const lesson = 'Lezione 3: graffe }; e virgolette "doppie"';
  assert.deepEqual(collectVideos(extractInitialData(FIXTURE), NOW), [
    // "Oggi", header after the contents: videoRenderer, two reelItemRenderer Shorts, lockupViewModel.
    video('oggiVideo01', lesson, '2026-11-30', { channel: 'Canale Cucina', durationSec: 12 * 60 + 34 }),
    video('oggiShort01', 'Short di oggi uno', '2026-11-30', { isShort: true }),
    video('oggiShort02', 'Short di oggi due', '2026-11-30', { isShort: true }),
    video('oggiLockup1', 'Concerto dal vivo', '2026-11-30', { channel: 'Orchestra Sinfonica', durationSec: 3723 }),
    // "Ieri", header before the contents: lockupViewModel, two shortsLockupViewModel Shorts, a video seen again.
    video('ieriLockup1', 'Documentario sulle Alpi', '2026-11-29', { channel: 'Natura e Montagna', durationSec: 45 * 60 }),
    video('ieriShorts1', 'Gatto che salta', '2026-11-29', { isShort: true }),
    video('ieriShorts2', 'Trucco di magia', '2026-11-29', { isShort: true }),
    video('oggiVideo01', lesson, '2026-11-29', { channel: 'Canale Cucina', durationSec: 12 * 60 + 34 }),
    // "venerdì": a live video with neither channel nor length, a shortsLockupViewModel Short.
    video('venerdiLive', 'Diretta: notizie', '2026-11-27'),
    video('venerdiShrt', 'Short del venerdì', '2026-11-27', { isShort: true }),
    // "24 nov": videoRenderer with its title in two runs, lockupViewModel.
    video('nov24Video1', 'Corso di chitarra – lezione 1', '2026-11-24', { channel: 'Musica Facile', durationSec: 8 * 60 + 5 }),
    video('nov24Lockup', 'Storia di Roma', '2026-11-24', { channel: 'Storia Viva', durationSec: 3600 }),
  ]);
});

test('collectVideos gives a section header to its own videos wherever its key sits', () => {
  const data = page([
    section('Oggi', [plainVideo('aaaaaaaaaaa', 'A')]),
    section('Ieri', [plainVideo('bbbbbbbbbbb', 'B')], { headerFirst: true }),
    section('sabato', [plainVideo('ccccccccccc', 'C'), plainVideo('ddddddddddd', 'D')]),
  ]);
  const videos = collectVideos(data, NOW);
  assert.deepEqual(ids(videos), ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd']);
  assert.deepEqual(days(videos), ['2026-11-30', '2026-11-29', '2026-11-28', '2026-11-28']);
});

test('collectVideos never guesses a day: none before the first header, none under a header that is not a day', () => {
  const data = page([
    { itemSectionRenderer: { contents: [plainVideo('aaaaaaaaaaa', 'A')] } },
    section('Oggi', [plainVideo('bbbbbbbbbbb', 'B')]),
    section('Questa settimana', [plainVideo('ccccccccccc', 'C')]),
  ]);
  assert.deepEqual(days(collectVideos(data, NOW)), [null, '2026-11-30', null]);
});

test('collectVideos needs an 11-character id and a title, and counts each video object once', () => {
  const data = page([
    section('Oggi', [
      { watchEndpoint: { videoId: 'nnnnnnnnnnn' } }, // an id without a title
      { videoRenderer: { videoId: 'short-id', title: { simpleText: 'Id troppo corto' } } },
      { videoRenderer: { videoId: 'eeeeeeeeeee', title: { simpleText: '   ' } } }, // an empty title
      { lockupViewModel: { contentId: 'PLxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', metadata: { lockupMetadataViewModel: { title: { content: 'Playlist' } } } } },
      {
        // One object holding two videos through plain objects: both are found, nothing else.
        pair: { left: plainVideo('lllllllllll', 'Sinistra'), right: plainVideo('rrrrrrrrrrr', 'Destra') },
      },
    ]),
  ]);
  assert.deepEqual(
    collectVideos(data, NOW).map((v) => [v.videoId, v.title]),
    [['lllllllllll', 'Sinistra'], ['rrrrrrrrrrr', 'Destra']],
  );
});

test('collectVideos returns no video for data without any', () => {
  assert.deepEqual(collectVideos(null, NOW), []);
  assert.deepEqual(collectVideos(undefined, NOW), []);
  assert.deepEqual(collectVideos({}, NOW), []);
  assert.deepEqual(collectVideos(page([section('Oggi', [])]), NOW), []);
});

test('headerToDay: "Oggi"/"Today" and "Ieri"/"Yesterday", in any case', () => {
  for (const text of ['Oggi', 'oggi', 'OGGI', '  Oggi  ', 'Today', 'today']) assert.equal(headerToDay(text, NOW), '2026-11-30', text);
  for (const text of ['Ieri', 'ieri', 'Yesterday', 'YESTERDAY']) assert.equal(headerToDay(text, NOW), '2026-11-29', text);
  // Across a month and a year boundary.
  assert.equal(headerToDay('Ieri', on(2027, 1, 1)), '2026-12-31');
  assert.equal(headerToDay('Yesterday', on(2026, 3, 1)), '2026-02-28');
});

test('headerToDay: weekday names in Italian and English are the last such day before today', () => {
  // 30 Nov 2026 is a Monday: Sunday is yesterday, Monday is a week ago.
  const expected = {
    '2026-11-29': ['domenica', 'Sunday'],
    '2026-11-28': ['sabato', 'Saturday'],
    '2026-11-27': ['venerdì', 'venerdi', 'Friday'],
    '2026-11-26': ['giovedì', 'giovedi', 'Thursday'],
    '2026-11-25': ['mercoledì', 'mercoledi', 'Wednesday'],
    '2026-11-24': ['martedì', 'martedi', 'Tuesday'],
    '2026-11-23': ['lunedì', 'lunedi', 'Monday', 'LUNEDÌ'],
  };
  for (const [day, names] of Object.entries(expected)) {
    for (const name of names) assert.equal(headerToDay(name, NOW), day, name);
  }
  // Seen on Thursday 3 December 2026, the same names point to that week.
  assert.equal(headerToDay('lunedì', on(2026, 12, 3)), '2026-11-30');
  assert.equal(headerToDay('Wednesday', on(2026, 12, 3)), '2026-12-02');
  assert.equal(headerToDay('giovedì', on(2026, 12, 3)), '2026-11-26');
});

test('headerToDay: dates as "27 nov" and "Nov 27", every month, both languages', () => {
  assert.equal(headerToDay('27 nov', NOW), '2026-11-27');
  assert.equal(headerToDay('Nov 27', NOW), '2026-11-27');
  assert.equal(headerToDay('27 Nov.', NOW), '2026-11-27');
  assert.equal(headerToDay('nov. 27', NOW), '2026-11-27');
  assert.equal(headerToDay('3 novembre', NOW), '2026-11-03');
  assert.equal(headerToDay('November 3', NOW), '2026-11-03');
  assert.equal(headerToDay(`27${String.fromCharCode(0xa0)}nov`, NOW), '2026-11-27'); // a no-break space
  // Seen on the last day of 2026, every month of that year.
  const lastDay = on(2026, 12, 31);
  const italian = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  const italianFull = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const english = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const englishFull = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  for (let m = 0; m < 12; m += 1) {
    const day = `2026-${String(m + 1).padStart(2, '0')}-15`;
    assert.equal(headerToDay(`15 ${italian[m]}`, lastDay), day, italian[m]);
    assert.equal(headerToDay(`15 ${italianFull[m]}`, lastDay), day, italianFull[m]);
    assert.equal(headerToDay(`${english[m]} 15`, lastDay), day, english[m]);
    assert.equal(headerToDay(`${englishFull[m]} 15`, lastDay), day, englishFull[m]);
  }
  assert.equal(headerToDay('Sept 15', lastDay), '2026-09-15');
});

test('headerToDay: a date without a year is never after today ("27 dic" in January is last year)', () => {
  const jan3 = on(2027, 1, 3);
  assert.equal(headerToDay('27 dic', jan3), '2026-12-27');
  assert.equal(headerToDay('Dec 27', jan3), '2026-12-27');
  assert.equal(headerToDay('3 gen', jan3), '2027-01-03'); // today stays this year
  assert.equal(headerToDay('Jan 2', jan3), '2027-01-02');
  assert.equal(headerToDay('4 gen', jan3), '2026-01-04'); // tomorrow's date can only be last year's
  assert.equal(headerToDay('1 dic', NOW), '2025-12-01');
});

test('headerToDay: a date with its year keeps that year', () => {
  assert.equal(headerToDay('27 nov 2025', NOW), '2025-11-27');
  assert.equal(headerToDay('Nov 27, 2025', NOW), '2025-11-27');
  assert.equal(headerToDay('29 feb 2024', NOW), '2024-02-29');
});

test('headerToDay: null for a text that is not a day', () => {
  for (const text of [
    'Shorts', 'Cronologia', 'Questa settimana', '', '   ', 'nov', '27', '27 xyz', 'Oggi ieri',
    '32 nov', '31 feb', '29 feb 2025', '27 nov 25', '27 nov 2025 extra', 'Nov 27th',
  ]) {
    assert.equal(headerToDay(text, NOW), null, JSON.stringify(text));
  }
  assert.equal(headerToDay(null, NOW), null);
  assert.equal(headerToDay(undefined, NOW), null);
  assert.equal(headerToDay(27, NOW), null);
});
