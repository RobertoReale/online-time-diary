// Extension popup (spec B5, "Popup"): shows today's three numbers, controls recording
// pause (setting `meta.paused` as in M1.3), and opens the dashboard in a tab. Reads and
// writes the database directly on the shared chrome-extension:// origin.

import { db, getMeta, setMeta } from '../background/db.js';
import { computeDaySummary } from '../background/summary.js';
import { localDay } from '../shared/utils.js';
import { activePause, pauseStatusText, pauseUntilFor, popupSummary } from './popup-model.js';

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

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'data-changed' && message.day === localDay(Date.now())) {
    refresh();
  }
});

refresh();
