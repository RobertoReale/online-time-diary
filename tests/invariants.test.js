// Guards for the invariants of PLAN.md section 2 that can be checked statically.
// They pass trivially on an empty scaffold and protect every later task.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Directories that never hold extension code.
const SKIPPED_DIRS = new Set([
  'lib',
  'tests',
  'node_modules',
  'docs',
  'test-results',
  'playwright-report',
]);

/** Repo-relative paths (forward slashes) of every .js/.mjs file under `dir`. */
function listScripts(dir, { skipTopLevel = SKIPPED_DIRS } = {}) {
  const out = [];
  const absDir = join(ROOT, dir);
  if (!existsSync(absDir)) return out;
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue;
      if (dir === '' && skipTopLevel.has(entry.name)) continue;
      out.push(...listScripts(rel, { skipTopLevel }));
    } else if (/\.m?js$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

function read(relPath) {
  return readFileSync(join(ROOT, ...relPath.split('/')), 'utf8');
}

// --- Invariant 1: no network request except the two to youtube.com ---------

const NETWORK_APIS = /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bsendBeacon\b|\bEventSource\b/;

// The only two requests the extension may make (spec B2 and B3b). A use of a
// network API is allowed only on a line that names one of these endpoints.
const ALLOWED_ENDPOINTS = [
  'https://www.youtube.com/oembed',
  'https://www.youtube.com/feed/history',
];

/** Returns `file:line: text` for every network API use not on the allow list. */
function findForbiddenNetworkUses(relPath, source) {
  const found = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (!NETWORK_APIS.test(line)) return;
    if (ALLOWED_ENDPOINTS.some((url) => line.includes(url))) return;
    found.push(`${relPath}:${i + 1}: ${line.trim()}`);
  });
  return found;
}

test('invariant 1: the network scanner flags unlisted requests and accepts the two allowed ones', () => {
  const bad = [
    "fetch('https://example.com/collect')",
    'const xhr = new XMLHttpRequest();',
    "new WebSocket('wss://example.com')",
    "navigator.sendBeacon('/x', data)",
    "new EventSource('/stream')",
    'await fetch (url)',
  ];
  for (const line of bad) {
    assert.equal(findForbiddenNetworkUses('sample.js', line).length, 1, line);
  }
  const good = [
    "const r = await fetch('https://www.youtube.com/feed/history', { credentials: 'include' });",
    'await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`)',
    'const prefetched = true; // no request here',
  ];
  for (const line of good) {
    assert.deepEqual(findForbiddenNetworkUses('sample.js', line), [], line);
  }
});

test('invariant 1: extension code makes no network request outside the youtube.com allow list', () => {
  const offenders = listScripts('').flatMap((file) => findForbiddenNetworkUses(file, read(file)));
  assert.deepEqual(offenders, [], `network requests not on the allow list:\n${offenders.join('\n')}`);
});

// --- Invariant 2: manifest permissions are exactly the approved ones ------

// The spec's six, plus `nativeMessaging`, approved by the owner at task M10.1 for the local
// archive (it starts a program on this PC and reaches no network).
const SPEC_PERMISSIONS = ['tabs', 'history', 'idle', 'storage', 'unlimitedStorage', 'alarms', 'nativeMessaging'];
const SPEC_HOST_PERMISSIONS = ['https://www.youtube.com/*'];

test('invariant 2: manifest permissions, host permissions and incognito are exactly the approved ones', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.manifest_version, 3);
  // A `key` would change the extension's id, and Chrome would open an empty database.
  assert.equal(manifest.key, undefined, 'no key in the manifest');
  assert.deepEqual([...manifest.permissions].sort(), [...SPEC_PERMISSIONS].sort());
  assert.equal(new Set(manifest.permissions).size, manifest.permissions.length, 'duplicate permission');
  assert.deepEqual([...manifest.host_permissions].sort(), [...SPEC_HOST_PERMISSIONS].sort());
  assert.equal(manifest.incognito, 'not_allowed');
  assert.deepEqual(manifest.optional_permissions ?? [], [], 'no optional permissions');
  assert.deepEqual(manifest.optional_host_permissions ?? [], [], 'no optional host permissions');
  for (const script of manifest.content_scripts ?? []) {
    for (const match of script.matches) {
      assert.ok(SPEC_HOST_PERMISSIONS.includes(match), `content script matches ${match}`);
    }
  }
});

// --- Invariant 4: no setInterval in the service worker --------------------

test('invariant 4: nothing under background/ uses setInterval', () => {
  const offenders = listScripts('background').filter((file) => /\bsetInterval\b/.test(read(file)));
  assert.deepEqual(offenders, [], `setInterval found in: ${offenders.join(', ')}`);
});

// --- Invariant 5: content scripts are classic scripts ---------------------

test('invariant 5: content scripts (content/youtube.js) have no import or export', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const files = (manifest.content_scripts ?? []).flatMap((script) => script.js ?? []);
  assert.ok(files.includes('content/youtube.js'), 'manifest lists content/youtube.js');
  for (const file of files) {
    if (!existsSync(join(ROOT, ...file.split('/')))) continue; // created by a later task
    const source = read(file);
    // Compiling as a classic script throws on any static import or export.
    assert.doesNotThrow(() => new vm.Script(source, { filename: file }), `${file} must not use import/export`);
    assert.doesNotMatch(source, /\bimport\s*\(/, `${file} must not use dynamic import()`);
  }
});

test('invariant 5: the classic-script check rejects import and export', () => {
  assert.throws(() => new vm.Script("import x from './x.js';"));
  assert.throws(() => new vm.Script('export const x = 1;'));
  assert.doesNotThrow(() => new vm.Script('function important() { return 1; }'));
});
