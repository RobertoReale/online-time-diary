// Dashboard (spec B5): the navigation between the six views, "Oggi" and "Settimana / Mese".
// It reads the database directly (extension pages share its origin with the service
// worker), draws what the pure models compute, and redraws when the service worker
// announces `{ type: 'data-changed', day }`, or every 30 s as a safety net. Nothing leaves
// the browser.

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
import {
  YOUTUBE_COLUMNS,
  youtubeByDevice,
  youtubeChannels,
  longestVideos,
  watchedByHour,
  youtubeSearches,
} from './youtube-model.js';
import {
  parsePeriod,
  periodQuery,
  previousPeriod,
  nextPeriod,
  currentPeriod,
  periodLabel,
  previousName,
  comparedDays,
  elapsedDays,
  periodTotals,
  periodChannels,
  categoryStack,
  weekdayHourMap,
  youtubeHours,
  formatChange,
  comparisonLines,
  missingSummaryDays,
} from './period-model.js';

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

/** The view named by the URL fragment; views with parameters keep them after a `?`. */
function currentView() {
  const name = location.hash.slice(1).split('?')[0];
  return VIEWS.includes(name) ? name : DEFAULT_VIEW;
}

function currentQuery() {
  const idx = location.hash.indexOf('?');
  return idx === -1 ? '' : location.hash.slice(idx + 1);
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
  else if (view === 'settimana') refreshPeriod();
}

function renderDevicesValue(node, pcSec, phoneSec) {
  // Each length on one piece, so a narrow card breaks the line only at the " / ".
  node.replaceChildren(
    element('span', { className: 'nowrap', text: formatDuration(pcSec) }),
    ' / ',
    element('span', { className: 'nowrap', text: formatDuration(phoneSec) }),
  );
  node.dataset.pcSec = String(pcSec);
  node.dataset.phoneSec = String(phoneSec);
}

function updatedStatusText() {
  const now = Date.now();
  return `Aggiornato alle ${formatClock(now)}:${String(new Date(now).getSeconds()).padStart(2, '0')}`;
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
  renderDevicesValue(devices, stats.devices.pcSec, stats.devices.phoneSec);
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
  for (const axis of Object.values(chart.options.scales)) {
    axis.ticks.color = text;
    axis.title.color = text;
    axis.grid.color = grid;
  }
  if (chart.options.plugins?.legend?.labels) {
    chart.options.plugins.legend.labels.color = text;
  }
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

/**
 * Fills the list `id` with `items`, each `{ name, detail, sec }` (or `timeText` in place
 * of the length of `sec`), or with `emptyText`.
 */
function renderRanking(id, items, emptyText) {
  const list = byId(id);
  if (items.length === 0) {
    list.replaceChildren(element('li', { className: 'empty muted', text: emptyText }));
    return;
  }
  list.replaceChildren(
    ...items.map(({ name, detail, sec, timeText }) => {
      const item = element('li');
      const label = element('span', { className: 'name', text: name, title: name });
      if (detail) label.append(' ', element('span', { className: 'detail', text: detail }));
      item.append(label, element('span', { className: 'time', text: timeText ?? formatDuration(sec) }));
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

// ---------------------------------------------------------------------------------------
// The YouTube section of "Oggi" (spec B5, "Vista YouTube")

/** The rows of the per-device numbers: label, value and text of one column's counts. */
const YOUTUBE_ROWS = [
  { metric: 'watched', label: 'Minuti guardati', value: (c) => c.watchedMinutes, text: (c) => `${c.watchedMinutes} min` },
  { metric: 'videos', label: 'Video', value: (c) => c.videos, text: (c) => String(c.videos) },
  { metric: 'shorts', label: 'Shorts', value: (c) => c.shorts, text: (c) => String(c.shorts) },
  {
    metric: 'background',
    label: 'Minuti in sottofondo',
    value: (c) => c.backgroundMinutes,
    text: (c) => `${c.backgroundMinutes} min`,
  },
];

function renderYoutubeNumbers(day, sessions) {
  const counts = youtubeByDevice(day, sessions);
  byId('yt-numbers').tBodies[0].replaceChildren(
    ...YOUTUBE_ROWS.map((row) => {
      const tr = element('tr');
      tr.dataset.metric = row.metric;
      const head = element('th', { text: row.label });
      head.scope = 'row';
      tr.append(head);
      for (const column of YOUTUBE_COLUMNS) {
        const cell = element('td', { className: column.key, text: row.text(counts[column.key]) });
        cell.dataset.device = column.key;
        cell.dataset.value = String(row.value(counts[column.key]));
        tr.append(cell);
      }
      return tr;
    }),
  );
}

let hourChart = null;
let hourSeconds = [];

/** The bar colour of the hour chart: the page's accent, which follows light and dark. */
function accentColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
}

/** Playback minutes by hour of the day, with Chart.js; all 24 hours on the axis. */
function renderHourChart(day, sessions) {
  hourSeconds = watchedByHour(day, sessions);
  const any = hourSeconds.some((sec) => sec > 0);
  byId('yt-hour-chart-box').hidden = !any;
  byId('yt-hour-empty').hidden = any;
  if (!any) return;
  const minutes = hourSeconds.map((sec) => Math.round((sec / 60) * 10) / 10);
  if (hourChart) {
    hourChart.data.datasets[0].data = minutes;
    hourChart.update();
    return;
  }
  const labels = hourSeconds.map((_, hour) => String(hour).padStart(2, '0'));
  hourChart = new Chart(byId('yt-hour-chart'), {
    type: 'bar',
    data: { labels, datasets: [{ data: minutes, backgroundColor: accentColor(), borderRadius: 3 }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => `${items[0].label}:00–${items[0].label}:59`,
            label: (item) => formatDuration(hourSeconds[item.dataIndex]),
          },
        },
      },
      scales: {
        x: { title: { display: false }, ticks: {}, grid: { display: false } },
        y: { beginAtZero: true, title: { display: true, text: 'minuti' }, ticks: {}, grid: {} },
      },
    },
  });
  applyChartTheme(hourChart);
  hourChart.update();
}

function renderYoutube(day, sessions) {
  renderYoutubeNumbers(day, sessions);
  renderRanking(
    'yt-channels',
    youtubeChannels(day, sessions).map(({ channel, watchedSec, videos }) => ({
      name: channel,
      detail: videos === 1 ? '1 video' : `${videos} video`,
      sec: watchedSec,
    })),
    'Nessun canale oggi.',
  );
  renderRanking(
    'yt-longest',
    longestVideos(day, sessions).map((video) => ({
      name: video.title || 'Video senza titolo',
      detail: [video.channel, video.isShort ? 'Short' : null, `guardato ${formatDuration(video.watchedSec)}`]
        .filter(Boolean)
        .join(' · '),
      sec: video.videoDurationSec,
    })),
    'Nessun video oggi.',
  );
  const searches = youtubeSearches(day, sessions);
  const list = byId('yt-searches');
  if (searches.length === 0) {
    list.replaceChildren(element('li', { className: 'empty muted', text: 'Nessuna ricerca su YouTube oggi.' }));
  } else {
    list.replaceChildren(
      ...searches.map((search) => {
        const item = element('li');
        item.dataset.id = search.id;
        const label = element('span', { className: 'name', text: search.query, title: search.query });
        label.append(' ', element('span', { className: 'detail', text: search.device }));
        item.append(element('span', { className: 'time', text: search.time }), label);
        return item;
      }),
    );
  }
  renderHourChart(day, sessions);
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
    renderYoutube(day, sessions);
    renderSessionList(day, sessions);
    document.body.dataset.day = day;
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

/**
 * Queued redraw for a view: a request arriving while a redraw is running triggers one more
 * redraw after it, so the last data always ends up on screen.
 */
function createRefresher(viewName, renderFn) {
  let rendering = null;
  let renderAgain = false;
  return function refresh() {
    if (currentView() !== viewName) return Promise.resolve();
    if (rendering) {
      renderAgain = true;
      return rendering;
    }
    rendering = (async () => {
      try {
        do {
          renderAgain = false;
          await renderFn();
        } while (renderAgain);
      } finally {
        rendering = null;
      }
    })();
    return rendering;
  };
}

const refreshToday = createRefresher('oggi', renderToday);

// ---------------------------------------------------------------------------------------
// "Settimana / Mese" (spec B5, row "Settimana / Mese" and YouTube view)

let shownPeriodDays = new Set();
let periodCategoryChart = null;
let periodStackData = { labels: [], datasets: [] };
let periodYtHourChart = null;
let periodYtCurrentHours = [];
let periodYtPrevHours = [];

function mutedBarColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--bar-muted').trim();
}

function navigatePeriod(period) {
  location.hash = `#settimana?${periodQuery(period)}`;
}

/**
 * Loads the stored summaries of `period` and `previous` up to `today`, computes any missing
 * ones from their sessions, stores missing past summaries (`day < today`), and returns the
 * sessions needed for the period's YouTube hourly chart.
 */
function loadPeriod(period, previous, today) {
  const compared = comparedDays(period, previous, today);
  const allElapsed = elapsedDays([...previous.days, ...period.days], today);
  return db.transaction('rw', db.sessions, db.summaries, async () => {
    const summaries = new Map();
    if (allElapsed.length > 0) {
      const stored = await db.summaries.bulkGet(allElapsed);
      allElapsed.forEach((day, i) => {
        if (stored[i]) summaries.set(day, stored[i]);
      });
    }
    const missing = missingSummaryDays(allElapsed, summaries, today);
    const sessionDays = [...new Set([...missing, ...compared.current, ...compared.previous])];
    const sessions = sessionDays.length > 0 ? await db.sessions.where('day').anyOf(sessionDays).toArray() : [];
    if (missing.length > 0) {
      const byDay = new Map(missing.map((day) => [day, []]));
      for (const s of sessions) byDay.get(s.day)?.push(s);
      const toStore = [];
      for (const day of missing) {
        const summary = computeDaySummary(day, byDay.get(day));
        summaries.set(day, summary);
        if (day < today) toStore.push(summary);
      }
      if (toStore.length > 0) await db.summaries.bulkPut(toStore);
    }
    return { summaries, sessions, compared };
  });
}

function renderPeriodControls(period, today) {
  byId('period-label').textContent = periodLabel(period);
  byId('period-kind-week').setAttribute('aria-pressed', String(period.kind === 'week'));
  byId('period-kind-month').setAttribute('aria-pressed', String(period.kind === 'month'));
  byId('period-next').disabled = nextPeriod(period).first > today;
  byId('period-current').disabled = period.days.includes(today);
}

function renderPeriodStats(totals) {
  const total = byId('period-stat-total');
  total.textContent = formatDuration(totals.totalSec);
  total.dataset.sec = String(totals.totalSec);
  renderDevicesValue(byId('period-stat-devices'), totals.byDevice.pc ?? 0, totals.byDevice.phone ?? 0);
  const ytMinutes = Math.round(totals.youtube.watchedSec / 60);
  const yt = byId('period-stat-youtube');
  yt.textContent = `${ytMinutes} min`;
  yt.dataset.minutes = String(ytMinutes);
  const bgMinutes = Math.round(totals.youtube.backgroundSec / 60);
  const bg = byId('period-stat-yt-bg');
  bg.textContent = `${bgMinutes} min`;
  bg.dataset.minutes = String(bgMinutes);
}

function renderPeriodCategoryChart(period, summaries) {
  periodStackData = categoryStack(period.days, summaries);
  const empty = periodStackData.datasets.length === 0;
  byId('period-category-chart-box').hidden = empty;
  byId('period-category-empty').hidden = !empty;
  if (empty) return;

  const datasets = periodStackData.datasets.map((ds) => ({
    label: ds.category,
    data: ds.sec.map((s) => Math.round((s / 60) * 10) / 10),
    backgroundColor: ds.color,
    borderRadius: 2,
  }));
  if (periodCategoryChart) {
    periodCategoryChart.data.labels = periodStackData.labels;
    periodCategoryChart.data.datasets = datasets;
    periodCategoryChart.update();
    return;
  }
  periodCategoryChart = new Chart(byId('period-category-chart'), {
    type: 'bar',
    data: { labels: periodStackData.labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: true, position: 'bottom', labels: {} },
        tooltip: {
          callbacks: {
            label: (item) =>
              `${item.dataset.label}: ${formatDuration(periodStackData.datasets[item.datasetIndex]?.sec[item.dataIndex])}`,
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: {}, grid: { display: false } },
        y: { stacked: true, beginAtZero: true, title: { display: true, text: 'minuti' }, ticks: {}, grid: {} },
      },
    },
  });
  applyChartTheme(periodCategoryChart);
  periodCategoryChart.update();
}

function renderPeriodComparison(period, compared, currentTotals, previousTotals) {
  const note = byId('period-comparison-note');
  const list = byId('period-comparison');
  if (compared.current.length === 0) {
    note.textContent = '';
    list.replaceChildren(element('li', { className: 'empty muted', text: 'Nessun dato per questo periodo.' }));
    return;
  }
  note.textContent = compared.partial
    ? `Confronto ${compared.current.length === 1 ? 'sul primo giorno' : `sui primi ${compared.current.length} giorni`} con ${previousName(period)}.`
    : `Confronto con ${previousName(period)}.`;
  const lines = comparisonLines(currentTotals, previousTotals);
  list.replaceChildren(
    ...lines.map((line) => {
      const li = element('li', { text: line.text });
      li.dataset.key = line.key;
      li.dataset.diffSec = String(line.diffSec);
      return li;
    }),
  );
}

function renderHeatmap(period, summaries) {
  const { rows, maxSec } = weekdayHourMap(period.days, summaries);
  byId('heatmap-wrap').hidden = maxSec === 0;
  byId('heatmap-empty').hidden = maxSec > 0;
  if (maxSec === 0) return;

  const table = byId('heatmap');
  const headRow = element('tr');
  headRow.append(element('th'));
  for (let hour = 0; hour < 24; hour++) {
    const th = element('th', { text: String(hour).padStart(2, '0') });
    th.scope = 'col';
    headRow.append(th);
  }
  table.tHead.replaceChildren(headRow);

  table.tBodies[0].replaceChildren(
    ...rows.map((row, weekday) => {
      const tr = element('tr');
      const head = element('th', { text: row.short, title: row.name });
      head.scope = 'row';
      tr.append(head);
      row.hours.forEach((sec, hour) => {
        const hh = String(hour).padStart(2, '0');
        const td = element('td', {
          className: 'heatmap-cell',
          title: `${row.name} ${hh}:00–${hh}:59 · ${formatDuration(sec)}`,
        });
        td.dataset.weekday = String(weekday);
        td.dataset.hour = String(hour);
        td.dataset.sec = String(sec);
        if (sec > 0) {
          const pct = Math.round(15 + (sec / maxSec) * 85);
          td.style.backgroundColor = `color-mix(in srgb, var(--accent) ${pct}%, var(--track))`;
        }
        tr.append(td);
      });
      return tr;
    }),
  );
}

function renderPeriodYtHourChart(period, compared, sessions) {
  periodYtCurrentHours = youtubeHours(compared.current, sessions);
  periodYtPrevHours = youtubeHours(compared.previous, sessions);
  const any = periodYtCurrentHours.some((s) => s > 0) || periodYtPrevHours.some((s) => s > 0);
  byId('period-yt-hour-chart-box').hidden = !any;
  byId('period-yt-hour-empty').hidden = any;
  if (!any) return;

  const toMinutes = (arr) => arr.map((sec) => Math.round((sec / 60) * 10) / 10);
  const currentData = toMinutes(periodYtCurrentHours);
  const prevData = toMinutes(periodYtPrevHours);
  const currentTitle = periodLabel(period);
  const prevTitle = previousName(period);
  if (periodYtHourChart) {
    periodYtHourChart.data.datasets[0].label = currentTitle;
    periodYtHourChart.data.datasets[0].data = currentData;
    periodYtHourChart.data.datasets[1].label = prevTitle;
    periodYtHourChart.data.datasets[1].data = prevData;
    periodYtHourChart.update();
    return;
  }
  const labels = periodYtCurrentHours.map((_, hour) => String(hour).padStart(2, '0'));
  periodYtHourChart = new Chart(byId('period-yt-hour-chart'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: currentTitle, data: currentData, backgroundColor: accentColor(), borderRadius: 2 },
        { label: prevTitle, data: prevData, backgroundColor: mutedBarColor(), borderRadius: 2 },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: true, position: 'bottom', labels: {} },
        tooltip: {
          callbacks: {
            title: (items) => `${items[0].label}:00–${items[0].label}:59`,
            label: (item) => {
              const source = item.datasetIndex === 0 ? periodYtCurrentHours : periodYtPrevHours;
              return `${item.dataset.label}: ${formatDuration(source[item.dataIndex])}`;
            },
          },
        },
      },
      scales: {
        x: { title: { display: false }, ticks: {}, grid: { display: false } },
        y: { beginAtZero: true, title: { display: true, text: 'minuti' }, ticks: {}, grid: {} },
      },
    },
  });
  applyChartTheme(periodYtHourChart);
  periodYtHourChart.update();
}

function renderPeriodYoutube(period, compared, currentTotals, previousTotals, periodTotalsAll, summaries, sessions, today) {
  const watchedSec = periodTotalsAll.youtube.watchedSec;
  const watchedMin = Math.round(watchedSec / 60);
  const watched = byId('period-yt-watched');
  watched.textContent = `${watchedMin} min`;
  watched.title = formatDuration(watchedSec);
  watched.dataset.minutes = String(watchedMin);
  watched.dataset.sec = String(watchedSec);

  const ytDiff = currentTotals.youtube.watchedSec - previousTotals.youtube.watchedSec;
  const change = byId('period-yt-change');
  change.textContent = compared.current.length === 0 ? '–' : `${formatChange(ytDiff)} (${previousName(period)})`;
  change.dataset.diffSec = String(ytDiff);

  const bgMin = Math.round(periodTotalsAll.youtube.backgroundSec / 60);
  byId('period-yt-background').textContent = `${bgMin} min`;

  renderRanking(
    'period-yt-channels',
    periodChannels(elapsedDays(period.days, today), summaries).map(({ channel, sec }) => ({ name: channel, sec })),
    'Nessun canale in questo periodo.',
  );
  renderPeriodYtHourChart(period, compared, sessions);
}

async function renderPeriod() {
  const today = localDay(Date.now());
  const period = parsePeriod(currentQuery(), today);
  const previous = previousPeriod(period);
  shownPeriodDays = new Set([...previous.days, ...period.days]);
  renderPeriodControls(period, today);
  const status = byId('period-status');
  try {
    const { summaries, sessions, compared } = await loadPeriod(period, previous, today);
    const periodTotalsAll = periodTotals(elapsedDays(period.days, today), summaries);
    const currentComparedTotals = periodTotals(compared.current, summaries);
    const previousComparedTotals = periodTotals(compared.previous, summaries);

    renderPeriodStats(periodTotalsAll);
    renderPeriodCategoryChart(period, summaries);
    renderPeriodComparison(period, compared, currentComparedTotals, previousComparedTotals);
    renderHeatmap(period, summaries);
    renderPeriodYoutube(
      period,
      compared,
      currentComparedTotals,
      previousComparedTotals,
      periodTotalsAll,
      summaries,
      sessions,
      today,
    );
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

const refreshPeriod = createRefresher('settimana', renderPeriod);

function switchPeriodKind(kind) {
  const today = localDay(Date.now());
  const period = parsePeriod(currentQuery(), today);
  if (period.kind === kind) return;
  const anchor = period.days.includes(today) ? today : period.first;
  navigatePeriod(currentPeriod(kind, anchor));
}

byId('period-kind-week').addEventListener('click', () => switchPeriodKind('week'));
byId('period-kind-month').addEventListener('click', () => switchPeriodKind('month'));

byId('period-prev').addEventListener('click', () => {
  const period = parsePeriod(currentQuery(), localDay(Date.now()));
  navigatePeriod(previousPeriod(period));
});

byId('period-next').addEventListener('click', () => {
  const period = parsePeriod(currentQuery(), localDay(Date.now()));
  navigatePeriod(nextPeriod(period));
});

byId('period-current').addEventListener('click', () => {
  const today = localDay(Date.now());
  const period = parsePeriod(currentQuery(), today);
  navigatePeriod(currentPeriod(period.kind, today));
});

// ---------------------------------------------------------------------------------------
// Start-up

window.addEventListener('hashchange', showCurrentView);

// The service worker's announcement after a write (spec B5, "Aggiornamento automatico").
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'data-changed') return;
  if (message.day === localDay(Date.now())) refreshToday();
  if (shownPeriodDays.has(message.day)) refreshPeriod();
});

setInterval(() => {
  if (currentView() === 'oggi') refreshToday();
  else if (currentView() === 'settimana') refreshPeriod();
}, SAFETY_REFRESH_MS);

// The charts' text, grid and accent follow the light or dark scheme; the page itself does
// it in CSS.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (hourChart) hourChart.data.datasets[0].backgroundColor = accentColor();
  if (periodYtHourChart) {
    periodYtHourChart.data.datasets[0].backgroundColor = accentColor();
    periodYtHourChart.data.datasets[1].backgroundColor = mutedBarColor();
  }
  for (const chart of [categoryChart, hourChart, periodCategoryChart, periodYtHourChart]) {
    if (!chart) continue;
    applyChartTheme(chart);
    chart.update();
  }
});

showCurrentView();
