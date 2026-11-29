// Dashboard (spec B5): the navigation between the six views and the "Oggi" view. It reads
// the database directly (extension pages share its origin with the service worker), draws
// what dashboard/today-model.js computes, and redraws when the service worker announces
// `{ type: 'data-changed', day }` for today, or every 30 s as a safety net. Nothing
// leaves the browser.

import { db } from '../background/db.js';
import { computeDaySummary } from '../background/summary.js';
import { localDay } from '../shared/utils.js';
import {
  TOP_SHOWN,
  formatDuration,
  formatClock,
  todayStats,
  timelineBlocks,
  hourTicks,
  categoryBars,
  topVideos,
  sessionRows,
  dayBounds,
} from './today-model.js';

/** The views of spec B5, by the name used in the page's URL fragment (`#oggi`, ...). */
const VIEWS = ['oggi', 'settimana', 'esplora', 'categorie', 'diario', 'impostazioni'];
const DEFAULT_VIEW = 'oggi';

/** Spec B5: the dashboard refreshes anyway every 30 s. */
const SAFETY_REFRESH_MS = 30_000;

const byId = (id) => document.getElementById(id);

function element(tag, { className, text, title } = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (title) node.title = title;
  return node;
}

// ---------------------------------------------------------------------------------------
// Navigation

/** The view named by the URL fragment; Esplora will keep its filters after a `?`. */
function currentView() {
  const name = location.hash.slice(1).split('?')[0];
  return VIEWS.includes(name) ? name : DEFAULT_VIEW;
}

function showCurrentView() {
  const view = currentView();
  for (const section of document.querySelectorAll('main > .view')) {
    section.hidden = section.dataset.view !== view;
  }
  for (const link of document.querySelectorAll('.views-nav a')) {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === 'oggi') refreshToday();
}

// ---------------------------------------------------------------------------------------
// "Oggi"

/**
 * The sessions and the summary of `day`, read together so a write cannot slip in between.
 * The service worker stores the summary with every write (PLAN.md M3.1); a day written
 * before that has none, and gets it computed here.
 */
function loadDay(day) {
  return db.transaction('r', db.sessions, db.summaries, async () => {
    const sessions = await db.sessions.where('day').equals(day).toArray();
    const stored = await db.summaries.get(day);
    return { sessions, summary: stored ?? computeDaySummary(day, sessions) };
  });
}

function renderStats(summary) {
  const stats = todayStats(summary);
  const total = byId('stat-total');
  total.textContent = stats.total.text;
  total.dataset.sec = String(stats.total.sec);
  const devices = byId('stat-devices');
  // Each length on one piece, so a narrow card breaks the line only at the " / ".
  devices.replaceChildren(
    element('span', { className: 'nowrap', text: stats.devices.pcText }),
    ' / ',
    element('span', { className: 'nowrap', text: stats.devices.phoneText }),
  );
  devices.dataset.pcSec = String(stats.devices.pcSec);
  devices.dataset.phoneSec = String(stats.devices.phoneSec);
  const youtube = byId('stat-youtube');
  youtube.textContent = stats.youtube.text;
  youtube.dataset.minutes = String(stats.youtube.minutes);
  const videos = byId('stat-videos');
  videos.textContent = stats.videos.text;
  videos.dataset.count = String(stats.videos.count);
}

function renderTimeline(day, sessions) {
  const ticks = hourTicks(day);
  const blocks = timelineBlocks(day, sessions);
  for (const track of document.querySelectorAll('.lane-track')) {
    const lines = ticks.slice(1, -1).map((tick) => {
      const line = element('div', { className: 'tick' });
      line.style.left = `${tick.leftPct}%`;
      return line;
    });
    // Pages in front first; videos in the background after, as a strip over their lower
    // part, so both stay visible where they overlap.
    const lane = blocks
      .filter((block) => block.lane === track.dataset.lane)
      .sort((a, b) => Number(a.background) - Number(b.background));
    const drawn = lane.map((block) => {
      const node = element('div', { className: block.background ? 'block background' : 'block', title: block.label });
      node.style.left = `${block.leftPct}%`;
      node.style.width = `${block.widthPct}%`;
      node.style.background = block.color;
      node.dataset.id = block.id;
      node.dataset.category = block.category;
      return node;
    });
    track.replaceChildren(...lines, ...drawn);
  }
  byId('hour-axis').replaceChildren(
    ...ticks.map((tick) => {
      const label = element('span', { text: tick.label });
      label.style.left = `${tick.leftPct}%`;
      return label;
    }),
  );
}

let categoryChart = null;
let chartBars = [];

function chartTheme() {
  const style = getComputedStyle(document.documentElement);
  return { text: style.getPropertyValue('--muted').trim(), grid: style.getPropertyValue('--border').trim() };
}

function applyChartTheme(chart) {
  const { text, grid } = chartTheme();
  const { x, y } = chart.options.scales;
  x.ticks.color = text;
  x.title.color = text;
  x.grid.color = grid;
  y.ticks.color = text;
}

/** The bars by category, with Chart.js (vendored, global `Chart`); minutes on the axis. */
function renderCategoryChart(summary) {
  chartBars = categoryBars(summary);
  const box = byId('category-chart-box');
  box.hidden = chartBars.length === 0;
  byId('category-empty').hidden = chartBars.length > 0;
  if (chartBars.length === 0) return;
  box.style.height = `${chartBars.length * 32 + 48}px`;

  const labels = chartBars.map((bar) => bar.category);
  const minutes = chartBars.map((bar) => Math.round((bar.sec / 60) * 10) / 10);
  const colors = chartBars.map((bar) => bar.color);
  if (categoryChart) {
    categoryChart.data.labels = labels;
    categoryChart.data.datasets[0].data = minutes;
    categoryChart.data.datasets[0].backgroundColor = colors;
    categoryChart.update();
    return;
  }
  categoryChart = new Chart(byId('category-chart'), {
    type: 'bar',
    data: { labels, datasets: [{ data: minutes, backgroundColor: colors, borderRadius: 3, maxBarThickness: 22 }] },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (item) => formatDuration(chartBars[item.dataIndex]?.sec) } },
      },
      scales: {
        x: { beginAtZero: true, title: { display: true, text: 'minuti' }, ticks: {}, grid: {} },
        y: { ticks: {}, grid: { display: false } },
      },
    },
  });
  applyChartTheme(categoryChart);
  categoryChart.update();
}

/** Fills the list `id` with `items`, each `{ name, detail, sec }`, or with `emptyText`. */
function renderRanking(id, items, emptyText) {
  const list = byId(id);
  if (items.length === 0) {
    list.replaceChildren(element('li', { className: 'empty muted', text: emptyText }));
    return;
  }
  list.replaceChildren(
    ...items.map(({ name, detail, sec }) => {
      const item = element('li');
      const label = element('span', { className: 'name', text: name, title: name });
      if (detail) label.append(' ', element('span', { className: 'detail', text: detail }));
      item.append(label, element('span', { className: 'time', text: formatDuration(sec) }));
      return item;
    }),
  );
}

function renderRankings(day, summary, sessions) {
  renderRanking(
    'top-sites',
    (summary.topDomains ?? []).slice(0, TOP_SHOWN).map(({ domain, sec }) => ({ name: domain, sec })),
    'Nessun sito oggi.',
  );
  renderRanking(
    'top-videos',
    topVideos(day, sessions).map((video) => ({
      name: video.title || 'Video senza titolo',
      detail: [video.channel, video.isShort ? 'Short' : null].filter(Boolean).join(' · '),
      sec: video.watchedSec,
    })),
    'Nessun video oggi.',
  );
  renderRanking(
    'top-channels',
    (summary.youtube?.topChannels ?? []).slice(0, TOP_SHOWN).map(({ channel, sec }) => ({ name: channel, sec })),
    'Nessun canale oggi.',
  );
}

function renderSessionList(day, sessions) {
  const rows = sessionRows(day, sessions);
  const body = byId('session-list');
  if (rows.length === 0) {
    const tr = element('tr');
    const td = element('td', { className: 'muted', text: 'Nessuna sessione registrata oggi.' });
    td.colSpan = 5;
    tr.append(td);
    body.replaceChildren(tr);
    return;
  }
  body.replaceChildren(
    ...rows.map((row) => {
      const tr = element('tr');
      tr.dataset.id = row.id;
      const category = element('td');
      const swatch = element('span', { className: 'swatch' });
      swatch.style.background = row.color;
      category.append(swatch, row.category);
      const page = element('td', { text: row.title, title: row.domain });
      if (row.background) page.append(element('span', { className: 'tag', text: 'in sottofondo' }));
      if (row.estimated) page.append(element('span', { className: 'tag', text: 'stimata' }));
      tr.append(
        element('td', { className: 'time', text: row.time }),
        element('td', { className: 'number', text: formatDuration(row.durationSec) }),
        element('td', { text: row.device }),
        category,
        page,
      );
      return tr;
    }),
  );
}

async function renderToday() {
  const day = localDay(Date.now());
  const status = byId('today-status');
  try {
    const { sessions, summary } = await loadDay(day);
    byId('today-date').textContent = new Date(dayBounds(day).start).toLocaleDateString('it-IT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    renderStats(summary);
    renderTimeline(day, sessions);
    renderCategoryChart(summary);
    renderRankings(day, summary, sessions);
    renderSessionList(day, sessions);
    document.body.dataset.day = day;
    const now = Date.now();
    status.textContent = `Aggiornato alle ${formatClock(now)}:${String(new Date(now).getSeconds()).padStart(2, '0')}`;
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

let rendering = null;
let renderAgain = false;

/**
 * Redraws "Oggi" when it is the view on screen. A request that arrives while a redraw is
 * running makes one more redraw after it, so the last data always ends up on screen.
 */
function refreshToday() {
  if (currentView() !== 'oggi') return Promise.resolve();
  if (rendering) {
    renderAgain = true;
    return rendering;
  }
  rendering = (async () => {
    try {
      do {
        renderAgain = false;
        await renderToday();
      } while (renderAgain);
    } finally {
      rendering = null;
    }
  })();
  return rendering;
}

// ---------------------------------------------------------------------------------------
// Start-up

window.addEventListener('hashchange', showCurrentView);

// The service worker's announcement after a write (spec B5, "Aggiornamento automatico"):
// only today's data matters to the views built so far.
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'data-changed' && message.day === localDay(Date.now())) refreshToday();
});

setInterval(refreshToday, SAFETY_REFRESH_MS);

// The chart's text and grid follow the light or dark scheme; the page itself does it in CSS.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (!categoryChart) return;
  applyChartTheme(categoryChart);
  categoryChart.update();
});

showCurrentView();
