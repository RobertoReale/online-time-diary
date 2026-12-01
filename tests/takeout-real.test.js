// The Takeout import checked on the owner's real export (PLAN.md task M9.5; spec A2;
// invariant 7). tests/fixtures/private/takeout/ is git-ignored and absent on a clean clone,
// where every test here is skipped. What the tests check and print is shapes and counts
// only: never a title, a channel, a query or a URL from the export.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { IGNORED_REASONS, IMPORTED_KINDS, readTakeoutFile } from '../shared/takeout.js';
import { planTakeoutImport } from '../background/takeout-import.js';

const ROOT = fileURLToPath(new URL('./fixtures/private/takeout/', import.meta.url));

/** Every `.json` file under `dir`, subfolders included (the export as extracted). */
function jsonFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return jsonFiles(path);
    return /\.json$/i.test(entry.name) ? [path] : [];
  });
}

const FILES = jsonFiles(ROOT).sort();
const skip = FILES.length === 0 ? "no JSON file under tests/fixtures/private/takeout/ (the owner's export, git-ignored)" : false;

let files = null;
/** `{ name, kind, events }` of every file, read once for all the tests. */
function readFiles() {
  files ??= FILES.map((path) => ({
    name: relative(ROOT, path).replaceAll('\\', '/'),
    ...readTakeoutFile(readFileSync(path, 'utf8')),
  }));
  return files;
}

const allEvents = () => readFiles().flatMap((file) => file.events);

/** "2025: 120, 2026: 40": how many of `times` fall in each local year. */
function perYear(times) {
  const counts = new Map();
  for (const time of times) {
    const year = new Date(time).getFullYear();
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]).map(([year, n]) => `${year}: ${n}`).join(', ');
}

/** "2024-03-05": the local day of `ms`, for counts printed without anything else. */
function day(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('every real file is of a kind the import reads, or ignored with a reason', { skip }, (t) => {
  for (const file of readFiles()) {
    const imported = IMPORTED_KINDS.includes(file.kind);
    const reason = IGNORED_REASONS[file.kind];
    assert.ok(imported || (typeof reason === 'string' && reason !== ''), `${file.name}: ${file.kind}`);
    if (!imported) assert.equal(file.events.length, 0, `${file.name}: an ignored file gives no event`);
    t.diagnostic(`${file.name}: ${file.kind}, ${file.events.length} events${imported ? '' : ` (ignored: ${reason})`}`);
  }
});

/** True for a link to a YouTube search or channel page: activities a watch history never holds. */
function isSearchOrChannel(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/(^|\.)youtube\.com$/i.test(parsed.hostname)) return false;
  return parsed.pathname === '/results' || parsed.pathname.startsWith('/channel/');
}

test('a real watch history holds no YouTube search or channel page, unlike the activity log', { skip }, () => {
  // What tells the two apart (detectTakeoutFile): the activity log's likes and shares
  // look like watches, so only its other activities give it away.
  const watchFiles = readFiles().filter((file) => file.kind === 'yt-watch');
  assert.ok(watchFiles.length > 0, 'no watch history');
  for (const file of watchFiles) {
    const records = JSON.parse(readFileSync(join(ROOT, file.name), 'utf8').replace(/^\uFEFF/, ''));
    const isAd = (record) => (record.details ?? []).some((detail) => String(detail?.name).includes('Google Ads'));
    const others = records.filter((record) => !isAd(record) && isSearchOrChannel(record.titleUrl));
    assert.equal(others.length, 0, file.name);
  }
});

test('the real export holds watched videos', { skip }, (t) => {
  const kinds = new Map();
  for (const event of allEvents()) {
    const kind = event.kind === 'search' ? `search ${event.engine}` : event.kind;
    if (!kinds.has(kind)) kinds.set(kind, []);
    kinds.get(kind).push(event.time);
  }
  assert.ok((kinds.get('yt-watch')?.length ?? 0) > 0, 'no yt-watch event');
  for (const [kind, times] of [...kinds].sort()) {
    const oldest = times.reduce((a, b) => Math.min(a, b));
    const newest = times.reduce((a, b) => Math.max(a, b));
    t.diagnostic(`${kind}: ${times.length} events, ${day(oldest)} to ${day(newest)}; per year ${perYear(times)}`);
  }
});

test('every real video id has 11 characters, in the events and in the sessions planned', { skip }, () => {
  const ID = /^[\w-]{11}$/;
  const videos = allEvents().filter((event) => event.kind === 'yt-watch');
  assert.deepEqual(videos.filter((event) => !ID.test(event.videoId)).length, 0);
  const now = Date.now();
  const planned = planTakeoutImport(allEvents(), [], { trackingStartedAt: now, now }).add.filter((s) => s.yt);
  assert.ok(planned.length > 0);
  assert.equal(planned.filter((session) => !ID.test(session.yt.videoId)).length, 0);
});

test('every real event time is a valid date, not in the future', { skip }, () => {
  const now = Date.now();
  const bad = allEvents().filter(
    (event) => !Number.isFinite(event.time) || event.time > now || new Date(event.time).getFullYear() < 2000,
  );
  assert.equal(bad.length, 0);
});

test('planning the real import twice against an empty database gives identical ids; again on its result, nothing', { skip }, (t) => {
  const events = allEvents();
  const now = Date.now();
  const options = { trackingStartedAt: now, now };
  const first = planTakeoutImport(events, [], options);
  const second = planTakeoutImport(events, [], options);
  const ids = first.add.map((session) => session.id);
  assert.ok(ids.length > 0);
  assert.deepEqual(second.add.map((session) => session.id), ids);
  assert.equal(new Set(ids).size, ids.length, 'one id per session');
  assert.deepEqual(first.update, []);

  // Importing the same export again, over the first import, adds and changes nothing.
  const again = planTakeoutImport(events, first.add, options);
  assert.equal(again.add.length, 0);
  assert.equal(again.update.length, 0);
  assert.equal(again.skipped.imported, ids.length);

  const skipped = Object.entries(first.skipped).map(([reason, n]) => `${reason} ${n}`).join(', ');
  t.diagnostic(`${events.length} events: ${first.add.length} sessions to add; skipped: ${skipped}`);
  // Chrome's pages of a video or of a search count with the videos and the searches.
  const byWhat = new Map();
  for (const session of first.add) {
    const what = session.yt ? 'with a video' : session.search ? 'with a search' : 'of other pages';
    if (!byWhat.has(what)) byWhat.set(what, []);
    byWhat.get(what).push(session.start);
  }
  for (const [what, starts] of [...byWhat].sort()) t.diagnostic(`sessions ${what}: ${starts.length}; per year ${perYear(starts)}`);
});
