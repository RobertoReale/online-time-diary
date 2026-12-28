// Browser entry point for dashboard/search.html (Everything-style Video Archive & Search).

import { db, getMeta } from '../background/db.js';
import { RECLASSIFY_META_KEY } from '../background/classifier.js';
import { CATEGORIES_META_KEY, resolveCategories } from './categories-model.js';
import { createSearchPage } from './search-page.js';

async function loadCategories() {
  const [storedCategories, rules, overrides] = await Promise.all([
    getMeta(CATEGORIES_META_KEY),
    db.rules.toArray(),
    db.overrides.toArray(),
  ]);
  return resolveCategories(storedCategories, rules, overrides);
}

const dataSource = {
  /** Fast initial load: reads ONLY sessions with a YouTube videoId via the yt.videoId index. */
  loadVideos() {
    return db.transaction('r', db.sessions, db.ytMeta, db.meta, db.rules, db.overrides, async () => {
      const [sessions, ytMeta, totalSessionsCount, categories] = await Promise.all([
        db.sessions.where('yt.videoId').above('').toArray(),
        db.ytMeta.toArray(),
        db.sessions.count(),
        loadCategories(),
      ]);
      return { sessions, ytMeta, totalSessionsCount, categories };
    });
  },

  /** Full database load: reads every stored session (YouTube, searches, web pages). */
  loadAll() {
    return db.transaction('r', db.sessions, db.ytMeta, db.meta, db.rules, db.overrides, async () => {
      const [sessions, ytMeta, categories] = await Promise.all([
        db.sessions.toArray(),
        db.ytMeta.toArray(),
        loadCategories(),
      ]);
      return { sessions, ytMeta, totalSessionsCount: sessions.length, categories };
    });
  },

  /** Writes manual category overrides in one transaction (triggers service worker reclassification). */
  async applyOverrides(overrides) {
    await db.transaction('rw', db.overrides, () => db.overrides.bulkPut(overrides));
    schedulePostReclassifyRefresh();
  },
};

function openUrl(url) {
  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function copyText(text) {
  return navigator.clipboard.writeText(text);
}

function downloadText(filename, content, mimeType) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function syncUrl(qs) {
  const target = qs ? `${location.pathname}?${qs}` : location.pathname;
  if (`${location.pathname}${location.search}` !== target) {
    history.replaceState(null, '', target);
  }
}

const page = createSearchPage(document, document.getElementById('search-root'), {
  dataSource,
  openUrl,
  copyText,
  downloadText,
  syncUrl,
  confirm: (message) => window.confirm(message),
  initialSearch: location.search,
});

// Debounced live refresh when the service worker records new sessions or finishes reclassification.
let refreshTimer = null;
let reclassifyPollTimer = null;

function schedulePostReclassifyRefresh() {
  clearTimeout(reclassifyPollTimer);
  let sawActive = false;
  let attempts = 0;
  const check = async () => {
    reclassifyPollTimer = null;
    attempts += 1;
    const progress = await getMeta(RECLASSIFY_META_KEY).catch(() => undefined);
    if (progress) {
      sawActive = true;
      reclassifyPollTimer = setTimeout(check, 250);
      return;
    }
    await page.refresh();
    if (!sawActive && attempts < 2) {
      reclassifyPollTimer = setTimeout(check, 350);
    }
  };
  reclassifyPollTimer = setTimeout(check, 150);
}

chrome.runtime?.onMessage?.addListener((message) => {
  if (message?.type !== 'data-changed') return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    page.refresh();
  }, 800);
});
