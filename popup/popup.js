// Extension popup (spec B5, "Popup"): shows today's three numbers, controls recording
// pause (setting `meta.paused` as in M1.3), and opens the dashboard in a tab. Reads and
// writes the database directly on the shared chrome-extension:// origin.

import { db, getMeta, setMeta } from '../background/db.js';
import { computeDaySummary } from '../background/summary.js';
import {
  buildSearchIndex,
  formatItalianDay,
  highlightParts,
  searchItems,
} from '../shared/search.js';
import { localDay } from '../shared/utils.js';
import { initPageTheme } from '../shared/theme.js';
import { activePause, pauseStatusText, pauseUntilFor, popupSummary } from './popup-model.js';

initPageTheme();

const POPUP_SEARCH_LIMIT = 20;

const byId = (id) => document.getElementById(id);

const totalEl = byId('popup-total');
const topCategoryEl = byId('popup-top-category');
const topCategoryColorEl = byId('popup-top-category-color');
const youtubeEl = byId('popup-youtube');
const pauseStatusEl = byId('pause-status');
const pauseHourBtn = byId('pause-hour');
const pauseTomorrowBtn = byId('pause-tomorrow');
const pauseResumeBtn = byId('pause-resume');
const openDashboardBtn = byId('open-dashboard');
const openVideoSearchBtn = byId('open-video-search');
const searchInput = byId('popup-search-input');
const searchResultsBox = byId('popup-search-results');
const searchCountEl = byId('popup-search-count');
const searchOpenAllBtn = byId('popup-search-open-all');
const searchListEl = byId('popup-search-list');

const PAUSE_BUTTONS = [pauseHourBtn, pauseTomorrowBtn, pauseResumeBtn];

async function loadState() {
  const today = localDay(Date.now());
  return db.transaction('r', db.sessions, db.summaries, db.meta, async () => {
    const stored = await db.summaries.get(today);
    const summary = stored ?? computeDaySummary(today, await db.sessions.where('day').equals(today).toArray());
    const paused = await getMeta('paused');
    return { summary, paused };
  });
}

function renderSummary(summary) {
  const data = popupSummary(summary);
  totalEl.textContent = data.total.text;
  totalEl.dataset.sec = String(data.total.sec);

  if (data.topCategory) {
    topCategoryEl.textContent = data.topCategory.name;
    topCategoryEl.dataset.category = data.topCategory.name;
    topCategoryColorEl.hidden = false;
    topCategoryColorEl.style.background = data.topCategory.color;
  } else {
    topCategoryEl.textContent = 'Nessuna';
    delete topCategoryEl.dataset.category;
    topCategoryColorEl.hidden = true;
    topCategoryColorEl.style.background = '';
  }

  youtubeEl.textContent = data.youtube.text;
  youtubeEl.dataset.minutes = String(data.youtube.minutes);
}

function renderPause(paused, now = Date.now()) {
  const active = activePause(paused, now);
  pauseStatusEl.textContent = pauseStatusText(paused, now);
  pauseStatusEl.dataset.paused = String(active !== null);
  pauseResumeBtn.disabled = active === null;
}

async function refresh() {
  try {
    const { summary, paused } = await loadState();
    renderSummary(summary);
    renderPause(paused);
  } catch (error) {
    pauseStatusEl.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

async function updatePause(action) {
  for (const button of PAUSE_BUTTONS) button.disabled = true;
  try {
    const now = Date.now();
    if (action === 'resume') {
      await db.meta.delete('paused');
      renderPause(undefined, now);
    } else {
      const paused = { until: pauseUntilFor(action, now) };
      await setMeta('paused', paused);
      renderPause(paused, now);
    }
    // Ask the service worker to reconcile right away so the "II" badge and active
    // session update immediately rather than waiting for the next 30 s checkpoint.
    await chrome.runtime.sendMessage({ type: 'pause-changed' }).catch(() => {});
  } finally {
    pauseHourBtn.disabled = false;
    pauseTomorrowBtn.disabled = false;
    const paused = await getMeta('paused').catch(() => undefined);
    renderPause(paused);
  }
}

pauseHourBtn.addEventListener('click', () => updatePause('hour'));
pauseTomorrowBtn.addEventListener('click', () => updatePause('tomorrow'));
pauseResumeBtn.addEventListener('click', () => updatePause('resume'));

openDashboardBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html') });
});

function openFullSearch(query = '') {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard/search.html${qs}`) });
}

openVideoSearchBtn.addEventListener('click', () => openFullSearch(searchInput.value));
searchOpenAllBtn.addEventListener('click', () => openFullSearch(searchInput.value));

// Lazy-loaded quick video search: only reads the video index from IndexedDB once the user types,
// keeping popup startup instant even with 100,000+ videos stored from Google Takeout.
let videoIndex = null;
let videoIndexPromise = null;
let quickResults = [];
let activeQuickIndex = -1;
let searchDebounce = null;

function ensureVideoIndex() {
  if (videoIndex) return Promise.resolve(videoIndex);
  if (videoIndexPromise) return videoIndexPromise;
  videoIndexPromise = db
    .transaction('r', db.sessions, db.ytMeta, async () => {
      const [sessions, ytMeta] = await Promise.all([
        db.sessions.where('yt.videoId').above('').toArray(),
        db.ytMeta.toArray(),
      ]);
      return buildSearchIndex(sessions, { ytMeta });
    })
    .then((idx) => {
      videoIndex = idx;
      return idx;
    })
    .finally(() => {
      videoIndexPromise = null;
    });
  return videoIndexPromise;
}

function appendHighlighted(node, text, terms) {
  for (const part of highlightParts(text, terms, false)) {
    if (part.hit) {
      const mark = document.createElement('mark');
      mark.textContent = part.text;
      node.append(mark);
    } else {
      node.append(document.createTextNode(part.text));
    }
  }
}

function renderQuickResults(res) {
  const shown = res.results.slice(0, POPUP_SEARCH_LIMIT);
  quickResults = shown;
  if (activeQuickIndex >= shown.length) activeQuickIndex = shown.length - 1;

  searchCountEl.textContent = res.error
    ? res.error
    : `${res.totalMatches.toLocaleString('it-IT')} video trovati`;
  searchOpenAllBtn.textContent =
    res.totalMatches > shown.length
      ? `Vedi tutti (${res.totalMatches.toLocaleString('it-IT')}) ↗`
      : 'Apri ricerca completa ↗';

  if (shown.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'popup-search-empty';
    empty.textContent = res.error ? 'Controlla la sintassi della ricerca.' : 'Nessun video trovato.';
    searchListEl.replaceChildren(empty);
    return;
  }

  searchListEl.replaceChildren(
    ...shown.map((item, idx) => {
      const li = document.createElement('li');
      li.className = idx === activeQuickIndex ? 'popup-search-item active' : 'popup-search-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'popup-search-row';
      const title = document.createElement('span');
      title.className = 'popup-search-title';
      title.title = item.title;
      appendHighlighted(title, item.title, res.highlightTerms);
      const meta = document.createElement('span');
      meta.className = 'popup-search-meta';
      const metaParts = [
        item.channel || null,
        item.day ? formatItalianDay(item.day) : null,
        item.watchCount > 1 ? `×${item.watchCount}` : null,
      ].filter(Boolean);
      meta.textContent = metaParts.join(' · ');
      btn.append(title, meta);
      btn.addEventListener('click', () => {
        if (item.url) chrome.tabs.create({ url: item.url });
      });
      li.append(btn);
      return li;
    }),
  );
}

async function runQuickSearch() {
  const query = searchInput.value.trim();
  if (!query) {
    searchResultsBox.hidden = true;
    quickResults = [];
    activeQuickIndex = -1;
    return;
  }
  searchResultsBox.hidden = false;
  if (!videoIndex) {
    searchCountEl.textContent = 'Caricamento archivio video…';
    searchListEl.replaceChildren();
  }
  try {
    const idx = await ensureVideoIndex();
    if (searchInput.value.trim() !== query) return;
    const res = searchItems(idx.videoEntries, query, { smartView: 'yt_all' });
    activeQuickIndex = res.results.length > 0 ? 0 : -1;
    renderQuickResults(res);
  } catch (error) {
    searchCountEl.textContent = `Errore: ${error?.message ?? error}`;
  }
}

searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounce);
  if (!searchInput.value.trim()) {
    runQuickSearch();
    return;
  }
  searchDebounce = setTimeout(runQuickSearch, 100);
});

searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && searchInput.value) {
    event.preventDefault();
    searchInput.value = '';
    runQuickSearch();
    return;
  }
  if (event.key === 'ArrowDown' && quickResults.length > 0) {
    event.preventDefault();
    activeQuickIndex = Math.min(quickResults.length - 1, activeQuickIndex + 1);
    if (videoIndex) renderQuickResults(searchItems(videoIndex.videoEntries, searchInput.value.trim(), { smartView: 'yt_all' }));
    return;
  }
  if (event.key === 'ArrowUp' && quickResults.length > 0) {
    event.preventDefault();
    activeQuickIndex = Math.max(0, activeQuickIndex - 1);
    if (videoIndex) renderQuickResults(searchItems(videoIndex.videoEntries, searchInput.value.trim(), { smartView: 'yt_all' }));
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || activeQuickIndex < 0 || !quickResults[activeQuickIndex]?.url) {
      openFullSearch(searchInput.value);
    } else {
      chrome.tabs.create({ url: quickResults[activeQuickIndex].url });
    }
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'data-changed') {
    videoIndex = null;
    if (message.day === localDay(Date.now())) refresh();
  }
});

refresh();
