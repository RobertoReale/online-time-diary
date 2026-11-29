// Playwright harness: Chromium with the unpacked extension loaded from the repository
// root, in a fresh temporary profile per test (spec, "Come si testa senza l'utente").
//
// Tests never reach the internet (PLAN.md invariant 6). The `context` fixture aborts
// every request it is not told about; a test serves pages with routeFixtures(), which
// answers from tests/fixtures/ and aborts every URL not in its map.

import { test as base, expect, chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures');

const SERVICE_WORKER_PATH = '/background/service-worker.js';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function isExtensionWorker(worker) {
  const url = new URL(worker.url());
  return url.protocol === 'chrome-extension:' && url.pathname === SERVICE_WORKER_PATH;
}

/** The extension's service worker, once it has started. */
async function extensionWorker(context) {
  return (
    context.serviceWorkers().find(isExtensionWorker) ??
    (await context.waitForEvent('serviceworker', { predicate: isExtensionWorker, timeout: 30_000 }))
  );
}

/**
 * Makes the tab tracker see an active user. Chromium takes chrome.idle's state from the
 * operating system, so on a PC nobody has touched for a minute it reads 'idle' (or
 * 'locked') and the tracker records nothing: the same test would pass or fail depending
 * on whether someone used the PC (PLAN.md invariant 6). A test of the idle rule can call
 * diarioDebug.setIdleOverride('idle') itself.
 */
async function overrideIdleState(context) {
  const worker = await extensionWorker(context);
  await expect
    .poll(() => worker.evaluate(() => typeof self.diarioDebug?.setIdleOverride).catch(() => 'unavailable'), {
      timeout: 30_000,
    })
    .toBe('function');
  await worker.evaluate(() => self.diarioDebug.setIdleOverride('active'));
}

// context.route() also intercepts the subresources extension pages load from
// chrome-extension:// (scripts, modules). Those are the extension's own files on disk,
// never the internet, so every route lets them through.
function isExtensionResource(request) {
  return request.url().startsWith('chrome-extension://');
}

/**
 * Serves each URL of `map` from a file in tests/fixtures/ and aborts every other
 * request of the context. `map` goes from absolute URL to a path relative to
 * tests/fixtures/, e.g. `{ 'https://site-a.test/': 'site-a.html' }`.
 */
export async function routeFixtures(context, map) {
  const files = new Map(
    Object.entries(map).map(([url, file]) => [new URL(url).href, join(FIXTURES_DIR, file)]),
  );
  await context.route('**/*', async (route) => {
    if (isExtensionResource(route.request())) return route.continue();
    const file = files.get(route.request().url());
    if (!file) return route.abort();
    const contentType = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    return route.fulfill({ status: 200, contentType, body: await readFile(file) });
  });
}

export const test = base.extend({
  // Overrides Playwright's own `context`, so the built-in `page` fixture opens its page
  // in this context, with the extension loaded.
  context: async ({}, use) => {
    // An empty userDataDir makes Playwright create a fresh temporary profile and
    // delete it when the context closes.
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${REPO_ROOT}`,
        `--load-extension=${REPO_ROOT}`,
        '--autoplay-policy=no-user-gesture-required',
      ],
    });
    // Abort everything but the extension's own files by default; routeFixtures()
    // registers a later route, which Playwright consults first.
    await context.route('**/*', (route) =>
      isExtensionResource(route.request()) ? route.continue() : route.abort(),
    );
    await overrideIdleState(context);
    await use(context);
    await context.close();
  },

  serviceWorker: async ({ context }, use) => {
    await use(await extensionWorker(context));
  },

  extensionId: async ({ serviceWorker }, use) => {
    await use(new URL(serviceWorker.url()).host);
  },
});

export { expect };
