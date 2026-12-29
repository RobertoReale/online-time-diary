// Dashboard (spec B5): the navigation between the six views, "Oggi", "Settimana / Mese",
// "Esplora", "Categorie", "Diario" and "Impostazioni". It reads the database directly (extension pages share its origin with
// the service worker), draws what the pure models compute, and redraws when the service
// worker announces `{ type: 'data-changed', day }`, or every 30 s as a safety net.
// Nothing leaves the browser.

import { db, getMeta, setMeta, putRule, deleteRule, putOverride, deleteOverride, storeJournal } from '../background/db.js';
import { concatJournals, llmText } from '../background/journal.js';
import { RECLASSIFY_META_KEY } from '../background/classifier.js';
import { computeDaySummary } from '../background/summary.js';
import { localDay } from '../shared/utils.js';
import { initPageTheme, themeButtonView } from '../shared/theme.js';
import {
  TOP_SHOWN,
  formatDuration,
  formatClock,
  todayStats,
  devicesSec,
  devicesStatLabel,
  timelineBlocks,
  timelineLanes,
  hourTicks,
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
  withoutEstimates,
  exactDaySummary,
  daySummaries,
  estimatedTotal,
  estimatedPart,
  splitCategoryBars,
  splitCategoryStack,
} from './estimates-model.js';
import {
  SYNC_META_KEYS,
  OTHER_COMPUTERS_NOTE,
  privacyFormValues,
  readPrivacyForm,
  syncSources,
  PAUSE_CHOICES,
  pauseUntilForChoice,
  RETENTION_OPTIONS,
  retentionFormValue,
  readRetentionForm,
  retentionText,
  retentionConfirmText,
  retentionDoneText,
  readDeletion,
  deletionConfirmText,
  deletionDoneText,
} from './settings-model.js';
import { PRIVACY_SETTINGS_KEY, applyPrivacy, normalizePrivacySettings } from '../shared/privacy.js';
import { RETENTION_META_KEY } from '../background/retention.js';
import { HUB_PUSH_META_KEY, hubPushText } from '../background/hub-push.js';
import {
  LAST_BACKUP_META_KEY,
  buildBackup,
  backupFileName,
  parseBackup,
  rowsToAdd,
  importDoneText,
  backupReminderText,
  lastBackupText,
} from '../background/backup.js';
import { activePause, pauseStatusText } from '../popup/popup-model.js';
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
  weekdayHourMap,
  youtubeHours,
  formatChange,
  comparisonLines,
  missingSummaryDays,
  monthChoices,
} from './period-model.js';
import {
  CATEGORIES_META_KEY,
  RULE_TYPES,
  assignableCategories,
  buildColorMap,
  filterRules,
  resolveCategories,
  resolveCategoryColor,
  ruleTypeLabel,
  serializeCategoriesMeta,
  sortOverrides,
  sortRules,
  unclassifiedQueue,
  channelReviewQueue,
  validateNewCategory,
  validateRuleInput,
} from './categories-model.js';
import { GROUP_BY, SORT_BY, defaultFilters, filterSessions, totalsOf } from '../shared/explore.js';
import { exploreStateToSearchUrl } from '../shared/search.js';
import {
  GROUP_LABELS,
  ROWS_SHOWN,
  SORT_LABELS,
  arrangeResults,
  bulkCategoryOverrides,
  exploreHash,
  exportFileName,
  groupLabel,
  loadBounds,
  parseExploreHash,
  resultRow,
  sessionsToCsv,
  sessionsToJson,
  sessionsToLlmText,
} from './explore-model.js';
import {
  daysInRange,
  isDay,
  journalFileName,
  journalJsonExport,
  journalPlan,
  journalStatusText,
  orderedRange,
  shiftDay,
} from './journal-model.js';
import {
  backfillView,
  eventParts,
  fileRow,
  importableEvents,
  isReadableName,
  isTooLarge,
  takeoutProgressView,
  takeoutResultView,
  tooLargeRow,
  unreadRow,
} from './takeout-model.js';
import {
  availableYears,
  buildMonthLlmText,
  buildMonthlyPackJson,
  buildRecapLlmText,
  computeRecap,
  coverageText,
  monthlyCategoryStack,
  parseRecapQuery,
  recapFileName,
  recapQuery,
} from './recap-model.js';
import { BACKFILL_META_KEY, BACKFILL_RUN_MESSAGE } from '../background/backfill.js';
import { TAKEOUT_IMPORT_MESSAGE, TAKEOUT_PART_MESSAGE, TAKEOUT_PROGRESS_MESSAGE } from '../background/takeout-import.js';

/** The views of the dashboard, by the name used in the page's URL fragment (`#oggi`, ...). */
const VIEWS = ['oggi', 'settimana', 'recap', 'esplora', 'categorie', 'diario', 'impostazioni'];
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
  renderBackupState();
  if (view === 'oggi') refreshToday();
  else if (view === 'settimana') refreshPeriod();
  else if (view === 'recap') refreshRecap();
  else if (view === 'esplora') refreshExplore();
  else if (view === 'categorie') refreshCategories();
  else if (view === 'diario') refreshJournal();
  else if (view === 'impostazioni') {
    refreshSettings();
    loadPrivacyForm();
    loadDataSettings();
  }
}

/**
 * The "PC / telefono" number of `node` from a summary's `byDevice`; the time of an unknown
 * device (PLAN.md task M9.4) is a third value, named in the label `labelNode`, when there
 * is any.
 */
function renderDevicesValue(node, labelNode, byDevice) {
  const { pc, phone, unknown } = devicesSec(byDevice);
  const values = unknown > 0 ? [pc, phone, unknown] : [pc, phone];
  // Each length on one piece, so a narrow card breaks the line only at the " / ".
  node.replaceChildren(
    ...values.flatMap((sec, i) => [...(i > 0 ? [' / '] : []), element('span', { className: 'nowrap', text: formatDuration(sec) })]),
  );
  node.dataset.pcSec = String(pc);
  node.dataset.phoneSec = String(phone);
  node.dataset.unknownSec = String(unknown);
  labelNode.textContent = devicesStatLabel(unknown);
}

function updatedStatusText() {
  const now = Date.now();
  return `Aggiornato alle ${formatClock(now)}:${String(new Date(now).getSeconds()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------------
// "includi stime" (spec B3b): one setting for "Oggi" and "Settimana / Mese", on by default.
// With it off, estimated sessions are left out of every number of the two views.

const INCLUDE_ESTIMATES_STORAGE_KEY = 'diario.includeEstimates';

/** The saved choice; on unless it was switched off (a page without storage keeps the default). */
function readIncludeEstimates() {
  try {
    return localStorage.getItem(INCLUDE_ESTIMATES_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

let includeEstimates = readIncludeEstimates();

function showIncludeEstimates() {
  for (const box of document.querySelectorAll('.include-estimates')) box.checked = includeEstimates;
  document.body.dataset.includeEstimates = String(includeEstimates);
}

for (const box of document.querySelectorAll('.include-estimates')) {
  box.addEventListener('change', () => {
    includeEstimates = box.checked;
    try {
      localStorage.setItem(INCLUDE_ESTIMATES_STORAGE_KEY, String(includeEstimates));
    } catch {
      // Not saved: the choice holds until the page is closed.
    }
    showIncludeEstimates();
    if (currentView() === 'oggi') refreshToday();
    else if (currentView() === 'settimana') refreshPeriod();
    else if (currentView() === 'recap') refreshRecap();
  });
}
showIncludeEstimates();

/**
 * A diagonal hatch in `color`, for Chart.js bars of estimated time (spec B3b, "barre
 * tratteggiate"); one pattern per colour, kept.
 */
const hatchPatterns = new Map();
function hatchPattern(color) {
  if (hatchPatterns.has(color)) return hatchPatterns.get(color);
  const size = 8;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.3;
  ctx.fillRect(0, 0, size, size);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (const offset of [-size, 0, size]) {
    ctx.moveTo(offset, size);
    ctx.lineTo(offset + size, 0);
  }
  ctx.stroke();
  const pattern = ctx.createPattern(canvas, 'repeat');
  hatchPatterns.set(color, pattern);
  return pattern;
}

// ---------------------------------------------------------------------------------------
// "Oggi"

/**
 * The sessions and the summary of `day`, read together so a write cannot slip in between.
 * The service worker stores the summary with every write (PLAN.md M3.1); a day written
 * before that has none, and gets it computed here.
 */
function loadDay(day) {
  return db.transaction('r', db.sessions, db.summaries, db.meta, db.rules, db.overrides, async () => {
    const [sessions, stored, storedCategories, rules, overrides] = await Promise.all([
      db.sessions.where('day').equals(day).toArray(),
      db.summaries.get(day),
      getMeta(CATEGORIES_META_KEY),
      db.rules.toArray(),
      db.overrides.toArray(),
    ]);
    const colorMap = buildColorMap(resolveCategories(storedCategories, rules, overrides));
    return { sessions, summary: stored ?? computeDaySummary(day, sessions), colorMap };
  });
}

/** Shows "di cui stimati …" in the note `id`, or hides it when nothing is estimated. */
function renderEstimatedNote(id, estimatedSec) {
  const note = byId(id);
  note.hidden = !(estimatedSec > 0);
  note.textContent = estimatedSec > 0 ? `di cui stimati ${formatDuration(estimatedSec)}` : '';
  note.dataset.sec = String(estimatedSec);
}

function renderStats(summary, estimatedSec, youtubeEstimatedSec = 0) {
  const stats = todayStats(summary);
  const total = byId('stat-total');
  total.textContent = stats.total.text;
  total.dataset.sec = String(stats.total.sec);
  renderEstimatedNote('stat-estimated', estimatedSec);
  const devices = byId('stat-devices');
  renderDevicesValue(devices, byId('stat-devices-label'), summary?.byDevice);
  const youtube = byId('stat-youtube');
  youtube.textContent = stats.youtube.text;
  youtube.dataset.minutes = String(stats.youtube.minutes);
  renderEstimatedNote('stat-youtube-estimated', youtubeEstimatedSec);
  const videos = byId('stat-videos');
  videos.textContent = stats.videos.text;
  videos.dataset.count = String(stats.videos.count);
}

function renderTimeline(day, sessions, colorMap) {
  const ticks = hourTicks(day);
  const blocks = timelineBlocks(day, sessions, colorMap);
  // The lane "Sconosciuto" only on a day with a session of an unknown device.
  const showUnknown = timelineLanes(day, sessions).includes('unknown');
  byId('lane-label-unknown').hidden = !showUnknown;
  document.querySelector('.lane-track[data-lane="unknown"]').hidden = !showUnknown;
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
      const node = element('div', { className: 'block', title: block.label });
      node.classList.toggle('background', block.background);
      node.classList.toggle('estimated', block.estimated);
      node.style.left = `${block.leftPct}%`;
      node.style.width = `${block.widthPct}%`;
      node.style.backgroundColor = block.color;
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

/**
 * The bars by category, with Chart.js (vendored, global `Chart`); minutes on the axis.
 * Each bar is measured time (solid, dataset 0) followed by estimated time (hatched,
 * dataset 1); `exact` is the day's summary without estimates.
 */
function renderCategoryChart(summary, exact, colorMap) {
  chartBars = splitCategoryBars(summary, exact, colorMap);
  const box = byId('category-chart-box');
  box.hidden = chartBars.length === 0;
  byId('category-empty').hidden = chartBars.length > 0;
  if (chartBars.length === 0) return;
  box.style.height = `${chartBars.length * 32 + 48}px`;

  const labels = chartBars.map((bar) => bar.category);
  const toMinutes = (sec) => Math.round((sec / 60) * 10) / 10;
  const exactMinutes = chartBars.map((bar) => toMinutes(bar.exactSec));
  const estimatedMinutes = chartBars.map((bar) => toMinutes(bar.estimatedSec));
  const colors = chartBars.map((bar) => bar.color);
  const hatches = colors.map(hatchPattern);
  if (categoryChart) {
    categoryChart.data.labels = labels;
    categoryChart.data.datasets[0].data = exactMinutes;
    categoryChart.data.datasets[0].backgroundColor = colors;
    categoryChart.data.datasets[1].data = estimatedMinutes;
    categoryChart.data.datasets[1].backgroundColor = hatches;
    categoryChart.update();
    return;
  }
  categoryChart = new Chart(byId('category-chart'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'misurato', data: exactMinutes, backgroundColor: colors, maxBarThickness: 22 },
        { label: 'stimato', data: estimatedMinutes, backgroundColor: hatches, maxBarThickness: 22 },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (item) => {
              const bar = chartBars[item.dataIndex];
              if (!bar) return '';
              if (bar.estimatedSec === 0) return formatDuration(bar.sec);
              return item.datasetIndex === 0
                ? `misurato: ${formatDuration(bar.exactSec)}`
                : `stimato: ${formatDuration(bar.estimatedSec)}`;
            },
          },
        },
      },
      scales: {
        x: { stacked: true, beginAtZero: true, title: { display: true, text: 'minuti' }, ticks: {}, grid: {} },
        y: { stacked: true, ticks: {}, grid: { display: false } },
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
  // The column of an unknown device only on a day that has a video of one.
  const { unknown } = counts;
  const showUnknown = unknown.videos + unknown.shorts > 0 || unknown.watchedSec > 0 || unknown.backgroundSec > 0;
  const columns = YOUTUBE_COLUMNS.filter((column) => !column.optional || showUnknown);
  // Its heading is added and removed, not hidden, so the table has only the columns shown.
  const headRow = byId('yt-numbers').tHead.rows[0];
  const unknownHead = headRow.querySelector('th[data-device="unknown"]');
  if (showUnknown && !unknownHead) {
    const head = element('th', { text: YOUTUBE_COLUMNS.find((column) => column.key === 'unknown').label });
    head.scope = 'col';
    head.dataset.device = 'unknown';
    headRow.insertBefore(head, headRow.lastElementChild);
  } else if (!showUnknown && unknownHead) {
    unknownHead.remove();
  }
  byId('yt-numbers').tBodies[0].replaceChildren(
    ...YOUTUBE_ROWS.map((row) => {
      const tr = element('tr');
      tr.dataset.metric = row.metric;
      const head = element('th', { text: row.label });
      head.scope = 'row';
      tr.append(head);
      for (const column of columns) {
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

function renderSessionList(day, sessions, colorMap) {
  const rows = sessionRows(day, sessions, colorMap);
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
    const { sessions: allSessions, summary: fullSummary, colorMap } = await loadDay(day);
    const exact = exactDaySummary(day, allSessions, fullSummary);
    const sessions = includeEstimates ? allSessions : withoutEstimates(allSessions);
    const summary = includeEstimates ? fullSummary : exact;
    byId('today-date').textContent = new Date(dayBounds(day).start).toLocaleDateString('it-IT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    renderStats(
      summary,
      includeEstimates ? estimatedTotal(fullSummary, exact) : 0,
      includeEstimates ? estimatedPart(fullSummary?.youtube?.watchedSec, exact?.youtube?.watchedSec) : 0,
    );
    renderTimeline(day, sessions, colorMap);
    renderCategoryChart(summary, exact, colorMap);
    renderRankings(day, summary, sessions);
    renderYoutube(day, sessions);
    renderSessionList(day, sessions, colorMap);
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
/** The seconds behind each dataset of the stacked chart, for its tooltips. */
let periodStackSeconds = [];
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
 * sessions of those days: the YouTube hourly chart needs them, and the estimates are told
 * apart from them (a stored summary counts estimates and measured time together).
 */
function loadPeriod(period, previous, today) {
  const compared = comparedDays(period, previous, today);
  const allElapsed = elapsedDays([...previous.days, ...period.days], today);
  return db.transaction('rw', db.sessions, db.summaries, db.meta, db.rules, db.overrides, async () => {
    const summaries = new Map();
    if (allElapsed.length > 0) {
      const stored = await db.summaries.bulkGet(allElapsed);
      allElapsed.forEach((day, i) => {
        if (stored[i]) summaries.set(day, stored[i]);
      });
    }
    const missing = missingSummaryDays(allElapsed, summaries, today);
    const [sessions, storedCategories, rules, overrides] = await Promise.all([
      allElapsed.length > 0 ? db.sessions.where('day').anyOf(allElapsed).toArray() : [],
      getMeta(CATEGORIES_META_KEY),
      db.rules.toArray(),
      db.overrides.toArray(),
    ]);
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
    const colorMap = buildColorMap(resolveCategories(storedCategories, rules, overrides));
    return { summaries, sessions, compared, colorMap };
  });
}

/**
 * The days that have data, for the month picker: those with a stored summary (kept when
 * old sessions are deleted by the retention) and those with sessions.
 */
async function loadDataDays() {
  const [summaryDays, sessionDays] = await Promise.all([
    db.summaries.toCollection().primaryKeys(),
    db.sessions.orderBy('day').uniqueKeys(),
  ]);
  return [...summaryDays, ...sessionDays];
}

/**
 * The month picker (PLAN.md task M9.4): every past month with data, so the imported past
 * is one choice away. It shows the month on view, or its prompt for a week.
 */
function renderMonthPicker(period, today, dataDays) {
  const select = byId('period-month');
  const shown = period.kind === 'month' ? period.first.slice(0, 7) : '';
  const prompt = element('option', { text: 'Vai al mese…' });
  prompt.value = '';
  const options = monthChoices(dataDays, today).map(({ value, label }) => {
    const option = element('option', { text: label });
    option.value = value;
    return option;
  });
  select.replaceChildren(prompt, ...options);
  select.value = options.some((option) => option.value === shown) ? shown : '';
}

function renderPeriodControls(period, today) {
  byId('period-label').textContent = periodLabel(period);
  byId('period-kind-week').setAttribute('aria-pressed', String(period.kind === 'week'));
  byId('period-kind-month').setAttribute('aria-pressed', String(period.kind === 'month'));
  byId('period-next').disabled = nextPeriod(period).first > today;
  byId('period-current').disabled = period.days.includes(today);
}

function renderPeriodStats(totals, estimated) {
  const total = byId('period-stat-total');
  total.textContent = formatDuration(totals.totalSec);
  total.dataset.sec = String(totals.totalSec);
  renderEstimatedNote('period-stat-estimated', estimated.totalSec);
  renderDevicesValue(byId('period-stat-devices'), byId('period-stat-devices-label'), totals.byDevice);
  const ytMinutes = Math.round(totals.youtube.watchedSec / 60);
  const yt = byId('period-stat-youtube');
  yt.textContent = `${ytMinutes} min`;
  yt.dataset.minutes = String(ytMinutes);
  renderEstimatedNote('period-stat-youtube-estimated', estimated.youtubeSec);
  const bgMinutes = Math.round(totals.youtube.backgroundSec / 60);
  const bg = byId('period-stat-yt-bg');
  bg.textContent = `${bgMinutes} min`;
  bg.dataset.minutes = String(bgMinutes);
}

/**
 * The stacked bars per day and category. Measured time comes first, one solid dataset per
 * category; the estimated time of a category, when it has any, is a hatched dataset
 * stacked on top (`estimated: true`, left out of the legend). `exact` maps a day to its
 * summary without estimates.
 */
function renderPeriodCategoryChart(period, summaries, exact, colorMap) {
  periodStackData = splitCategoryStack(period.days, summaries, exact, colorMap);
  const empty = periodStackData.datasets.length === 0;
  byId('period-category-chart-box').hidden = empty;
  byId('period-category-empty').hidden = !empty;
  if (empty) return;

  const toMinutes = (values) => values.map((s) => Math.round((s / 60) * 10) / 10);
  const solid = periodStackData.datasets.map((ds) => ({
    label: ds.category,
    data: toMinutes(ds.exactSec),
    backgroundColor: ds.color,
    seconds: ds.exactSec,
  }));
  const hatched = periodStackData.datasets
    .filter((ds) => ds.estimatedSec.some((sec) => sec > 0))
    .map((ds) => ({
      label: `${ds.category} (stima)`,
      estimated: true,
      data: toMinutes(ds.estimatedSec),
      backgroundColor: hatchPattern(ds.color),
      seconds: ds.estimatedSec,
    }));
  const datasets = [...solid, ...hatched];
  periodStackSeconds = datasets.map((ds) => ds.seconds);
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
        legend: {
          display: true,
          position: 'bottom',
          labels: { filter: (legendItem, data) => !data.datasets[legendItem.datasetIndex]?.estimated },
        },
        tooltip: {
          callbacks: {
            label: (item) =>
              `${item.dataset.label}: ${formatDuration(periodStackSeconds[item.datasetIndex]?.[item.dataIndex])}`,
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

function renderPeriodYoutube(period, compared, currentTotals, previousTotals, periodTotalsAll, summaries, sessions, today, estimatedSec = 0) {
  const watchedSec = periodTotalsAll.youtube.watchedSec;
  const watchedMin = Math.round(watchedSec / 60);
  const watched = byId('period-yt-watched');
  watched.textContent = `${watchedMin} min`;
  watched.title = formatDuration(watchedSec);
  watched.dataset.minutes = String(watchedMin);
  watched.dataset.sec = String(watchedSec);
  renderEstimatedNote('period-yt-estimated', estimatedSec);
  const note = byId('period-yt-estimated');
  if (!note.hidden) note.textContent = `(${note.textContent})`;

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
    const [loaded, dataDays] = await Promise.all([loadPeriod(period, previous, today), loadDataDays()]);
    renderMonthPicker(period, today, dataDays);
    const { compared, colorMap } = loaded;
    const { full, exact } = daySummaries([...loaded.summaries.keys()], loaded.summaries, loaded.sessions);
    // With "includi stime" off, every number of the view comes from measured sessions only.
    const summaries = includeEstimates ? full : exact;
    const sessions = includeEstimates ? loaded.sessions : withoutEstimates(loaded.sessions);
    const periodTotalsAll = periodTotals(elapsedDays(period.days, today), summaries);
    const currentComparedTotals = periodTotals(compared.current, summaries);
    const previousComparedTotals = periodTotals(compared.previous, summaries);

    const exactTotalsAll = periodTotals(elapsedDays(period.days, today), exact);
    const estimated = includeEstimates
      ? {
          totalSec: estimatedPart(periodTotalsAll.totalSec, exactTotalsAll.totalSec),
          youtubeSec: estimatedPart(periodTotalsAll.youtube.watchedSec, exactTotalsAll.youtube.watchedSec),
        }
      : { totalSec: 0, youtubeSec: 0 };

    renderPeriodStats(periodTotalsAll, estimated);
    renderPeriodCategoryChart(period, summaries, exact, colorMap);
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
      estimated.youtubeSec,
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

byId('period-month').addEventListener('change', (event) => {
  const month = event.target.value;
  if (month) navigatePeriod(parsePeriod(`mese=${month}`, localDay(Date.now())));
});

byId('period-current').addEventListener('click', () => {
  const today = localDay(Date.now());
  const period = parsePeriod(currentQuery(), today);
  navigatePeriod(currentPeriod(period.kind, today));
});

// ---------------------------------------------------------------------------------------
// "Categorie" (spec B4 "Coda 'da classificare'" and B5 row "Categorie")

let categoriesSnapshot = [];
let rulesSnapshot = [];
let colorMapSnapshot = new Map();
let editingRuleId = null;

function setFormError(id, message) {
  const node = byId(id);
  node.textContent = message || '';
  node.hidden = !message;
}

function buildSelectOptions(select, options, selectedValue) {
  select.replaceChildren(
    ...options.map(({ value, label }) => {
      const opt = element('option', { text: label });
      opt.value = value;
      return opt;
    }),
  );
  if (selectedValue && options.some((o) => o.value === selectedValue)) {
    select.value = selectedValue;
  }
}

function categoryOptionsForSelect(categories, includeExtra) {
  const list = assignableCategories(categories).map((c) => ({ value: c.name, label: c.name }));
  if (includeExtra && !list.some((o) => o.value === includeExtra)) {
    list.push({ value: includeExtra, label: includeExtra });
  }
  return list;
}

function loadCategoriesData() {
  return db.transaction('r', db.sessions, db.rules, db.overrides, db.meta, async () => {
    const [sessions, rules, overrides, storedCategories] = await Promise.all([
      db.sessions.toArray(),
      db.rules.toArray(),
      db.overrides.toArray(),
      getMeta(CATEGORIES_META_KEY),
    ]);
    return { sessions, rules, overrides, storedCategories };
  });
}

function renderQueue(queue, assignable, listId = 'unclassified-queue', emptyId = 'queue-empty') {
  const list = byId(listId);
  const empty = byId(emptyId);
  empty.hidden = queue.length > 0;
  list.hidden = queue.length === 0;
  if (queue.length === 0) {
    list.replaceChildren();
    return;
  }
  list.replaceChildren(
    ...queue.map((item) => {
      const li = element('li', { className: 'queue-item' });
      li.dataset.kind = item.kind;
      li.dataset.value = item.value;
      li.dataset.key = item.overrideKey;

      const head = element('div', { className: 'queue-item-head' });
      head.append(
        element('span', { className: 'tag', text: item.kind === 'channel' ? 'Canale YouTube' : 'Dominio' }),
        element('span', { className: 'queue-target', text: item.value }),
      );
      if (item.sampleTitle) {
        head.append(element('span', { className: 'queue-sample', text: item.sampleTitle, title: item.sampleTitle }));
      }
      const sessionsText = item.sessionCount === 1 ? '1 sessione' : `${item.sessionCount} sessioni`;
      head.append(element('span', { className: 'queue-time', text: `${formatDuration(item.totalSec)} · ${sessionsText}` }));

      const actions = element('div', { className: 'queue-actions' });
      for (const cat of assignable) {
        const btn = element('button', { className: 'cat-chip' });
        btn.type = 'button';
        btn.dataset.action = 'classify';
        btn.dataset.key = item.overrideKey;
        btn.dataset.category = cat.name;
        btn.dataset.label = item.value;
        if (item.category === cat.name) {
          btn.classList.add('is-current');
          btn.setAttribute('aria-current', 'true');
        }
        const swatch = element('span', { className: 'swatch' });
        swatch.style.background = cat.color;
        btn.append(swatch, cat.name);
        actions.append(btn);
      }

      li.append(head, actions);
      return li;
    }),
  );
}

function renderCategoryColors(categories) {
  const list = byId('category-colors');
  list.replaceChildren(
    ...categories.map((cat) => {
      const li = element('li', { className: 'category-color-row' });
      li.dataset.category = cat.name;

      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = cat.color;
      picker.dataset.action = 'category-color';
      picker.dataset.category = cat.name;
      picker.setAttribute('aria-label', `Colore per ${cat.name}`);

      const name = element('span', { className: 'category-color-name', text: cat.name });
      li.append(picker, name);

      if (cat.isDefault && cat.color !== cat.defaultColor) {
        const reset = element('button', { className: 'btn', text: 'Predefinito' });
        reset.type = 'button';
        reset.dataset.action = 'reset-category-color';
        reset.dataset.category = cat.name;
        li.append(reset);
      } else if (!cat.isDefault) {
        const del = element('button', { className: 'btn btn-danger', text: 'Elimina' });
        del.type = 'button';
        del.dataset.action = 'delete-category';
        del.dataset.category = cat.name;
        li.append(del);
      }
      return li;
    }),
  );

  const select = byId('rule-category');
  buildSelectOptions(select, categoryOptionsForSelect(categories), select.value);
}

function renderOverrides(overrides, categories, colorMap) {
  const rows = sortOverrides(overrides);
  const table = byId('overrides-table');
  const empty = byId('overrides-empty');
  table.hidden = rows.length === 0;
  empty.hidden = rows.length > 0;
  if (rows.length === 0) {
    byId('overrides-list').replaceChildren();
    return;
  }
  byId('overrides-list').replaceChildren(
    ...rows.map((entry) => {
      const tr = element('tr');
      tr.dataset.key = entry.key;

      const catCell = element('td');
      const swatch = element('span', { className: 'swatch' });
      swatch.style.background = resolveCategoryColor(entry.category, colorMap);
      const select = document.createElement('select');
      select.dataset.action = 'override-category';
      select.dataset.key = entry.key;
      select.setAttribute('aria-label', `Categoria per ${entry.value}`);
      buildSelectOptions(select, categoryOptionsForSelect(categories, entry.category), entry.category);
      catCell.append(swatch, select);

      const actionCell = element('td');
      const del = element('button', { className: 'btn btn-danger', text: 'Rimuovi' });
      del.type = 'button';
      del.dataset.action = 'delete-override';
      del.dataset.key = entry.key;
      actionCell.append(del);

      tr.append(
        element('td', { text: entry.kindLabel }),
        element('td', { className: 'value-cell', text: entry.value }),
        catCell,
        actionCell,
      );
      return tr;
    }),
  );
}

function renderRulesTable(rules, categories, colorMap) {
  const sorted = sortRules(rules);
  const query = byId('rules-filter').value;
  const filtered = filterRules(sorted, query);
  byId('rules-count').textContent =
    filtered.length === sorted.length ? `${sorted.length} regole` : `${filtered.length} di ${sorted.length} regole`;

  const table = byId('rules-table');
  const empty = byId('rules-empty');
  table.hidden = filtered.length === 0;
  empty.hidden = filtered.length > 0;
  const body = byId('rules-list');
  if (filtered.length === 0) {
    body.replaceChildren();
    return;
  }

  body.replaceChildren(
    ...filtered.map((rule) => {
      const tr = element('tr');
      tr.dataset.ruleId = String(rule.id);

      if (rule.id === editingRuleId) {
        const typeSelect = document.createElement('select');
        typeSelect.dataset.field = 'type';
        typeSelect.setAttribute('aria-label', 'Tipo regola');
        buildSelectOptions(
          typeSelect,
          RULE_TYPES.map((t) => ({ value: t.value, label: t.label })),
          rule.type,
        );

        const valueInput = document.createElement('input');
        valueInput.type = 'text';
        valueInput.value = rule.value ?? '';
        valueInput.dataset.field = 'value';
        valueInput.setAttribute('aria-label', 'Valore regola');

        const catSelect = document.createElement('select');
        catSelect.dataset.field = 'category';
        catSelect.setAttribute('aria-label', 'Categoria regola');
        buildSelectOptions(catSelect, categoryOptionsForSelect(categories, rule.category), rule.category);

        const priorityInput = document.createElement('input');
        priorityInput.type = 'number';
        priorityInput.step = '1';
        priorityInput.value = String(rule.priority ?? 0);
        priorityInput.dataset.field = 'priority';
        priorityInput.setAttribute('aria-label', 'Priorità regola');

        const actions = element('td');
        const wrap = element('div', { className: 'row-actions' });
        const save = element('button', { className: 'btn btn-primary', text: 'Salva' });
        save.type = 'button';
        save.dataset.action = 'save-rule';
        save.dataset.id = String(rule.id);
        const cancel = element('button', { className: 'btn', text: 'Annulla' });
        cancel.type = 'button';
        cancel.dataset.action = 'cancel-rule';
        wrap.append(save, cancel);
        actions.append(wrap);

        const tdType = element('td');
        tdType.append(typeSelect);
        const tdValue = element('td');
        tdValue.append(valueInput);
        const tdCat = element('td');
        tdCat.append(catSelect);
        const tdPri = element('td');
        tdPri.append(priorityInput);
        tr.append(tdType, tdValue, tdCat, tdPri, actions);
        return tr;
      }

      const catCell = element('td');
      const swatch = element('span', { className: 'swatch' });
      swatch.style.background = resolveCategoryColor(rule.category, colorMap);
      catCell.append(swatch, rule.category);

      const actions = element('td');
      const wrap = element('div', { className: 'row-actions' });
      const edit = element('button', { className: 'btn', text: 'Modifica' });
      edit.type = 'button';
      edit.dataset.action = 'edit-rule';
      edit.dataset.id = String(rule.id);
      const del = element('button', { className: 'btn btn-danger', text: 'Elimina' });
      del.type = 'button';
      del.dataset.action = 'delete-rule';
      del.dataset.id = String(rule.id);
      wrap.append(edit, del);
      actions.append(wrap);

      tr.append(
        element('td', { text: ruleTypeLabel(rule.type) }),
        element('td', { className: 'value-cell', text: rule.value ?? '' }),
        catCell,
        element('td', { className: 'priority-cell', text: String(rule.priority ?? 0) }),
        actions,
      );
      return tr;
    }),
  );
}

async function renderCategories({ preserveRuleEdit = false } = {}) {
  const status = byId('categories-status');
  try {
    const { sessions, rules, overrides, storedCategories } = await loadCategoriesData();
    categoriesSnapshot = resolveCategories(storedCategories, rules, overrides);
    rulesSnapshot = rules;
    colorMapSnapshot = buildColorMap(categoriesSnapshot);
    const assignable = assignableCategories(categoriesSnapshot);
    const queue = unclassifiedQueue(sessions, overrides);
    const channels = channelReviewQueue(sessions, overrides, rules);

    renderQueue(queue, assignable);
    renderQueue(channels.items, assignable, 'channel-queue', 'channel-queue-empty');
    const more = byId('channel-queue-more');
    more.hidden = channels.total <= channels.items.length;
    more.textContent = more.hidden
      ? ''
      : `Mostrati i ${channels.items.length} canali con più tempo su ${channels.total}: gli altri compaiono man mano che li controlli.`;
    renderCategoryColors(categoriesSnapshot);
    renderOverrides(overrides, categoriesSnapshot, colorMapSnapshot);
    if (!preserveRuleEdit || editingRuleId === null) {
      renderRulesTable(rulesSnapshot, categoriesSnapshot, colorMapSnapshot);
    }
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

const refreshCategories = createRefresher('categorie', () =>
  renderCategories({ preserveRuleEdit: editingRuleId !== null }),
);

let reclassifyPollTimer = null;

/**
 * Refreshes `view` (Categorie, or Esplora after "cambia categoria a tutti") once the
 * service worker finishes background reclassification (`meta.reclassifyProgress`
 * cleared), even when `data-changed` is inside the 5 s throttle window after a previous
 * edit.
 */
function schedulePostReclassifyRefresh(view = 'categorie', refresh = refreshCategories) {
  if (reclassifyPollTimer !== null) clearTimeout(reclassifyPollTimer);
  let sawActive = false;
  let attempts = 0;
  const check = async () => {
    reclassifyPollTimer = null;
    if (currentView() !== view) return;
    attempts += 1;
    const progress = await getMeta(RECLASSIFY_META_KEY).catch(() => undefined);
    if (progress) {
      sawActive = true;
      reclassifyPollTimer = setTimeout(check, 250);
      return;
    }
    await refresh();
    if (!sawActive && attempts < 2) {
      reclassifyPollTimer = setTimeout(check, 350);
    }
  };
  reclassifyPollTimer = setTimeout(check, 150);
}

async function onQueueClick(event) {
  const btn = event.target.closest('button[data-action="classify"]');
  if (!btn) return;
  const { key, category, label } = btn.dataset;
  await putOverride({ key, category });
  await refreshCategories();
  schedulePostReclassifyRefresh();
  byId('categories-status').textContent = `Classificato "${label}" come ${category}`;
}

byId('unclassified-queue').addEventListener('click', onQueueClick);
byId('channel-queue').addEventListener('click', onQueueClick);

byId('category-colors').addEventListener('change', async (event) => {
  const input = event.target.closest('input[data-action="category-color"]');
  if (!input) return;
  const { category } = input.dataset;
  const next = categoriesSnapshot.map((c) => (c.name === category ? { ...c, color: input.value } : c));
  await setMeta(CATEGORIES_META_KEY, serializeCategoriesMeta(next));
  await refreshCategories();
  byId('categories-status').textContent = `Colore aggiornato per "${category}"`;
});

byId('category-colors').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const { action, category } = btn.dataset;
  let next;
  if (action === 'reset-category-color') {
    next = categoriesSnapshot.map((c) => (c.name === category && c.defaultColor ? { ...c, color: c.defaultColor } : c));
  } else if (action === 'delete-category') {
    next = categoriesSnapshot.filter((c) => c.name !== category);
  } else {
    return;
  }
  await setMeta(CATEGORIES_META_KEY, serializeCategoriesMeta(next));
  await refreshCategories();
});

byId('add-category-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const nameInput = byId('new-category-name');
  const colorInput = byId('new-category-color');
  const result = validateNewCategory(nameInput.value, colorInput.value, categoriesSnapshot);
  if (!result.ok) {
    setFormError('category-form-error', result.error);
    return;
  }
  setFormError('category-form-error', '');
  const next = [...categoriesSnapshot, { ...result.category, isDefault: false, defaultColor: null }];
  await setMeta(CATEGORIES_META_KEY, serializeCategoriesMeta(next));
  nameInput.value = '';
  await refreshCategories();
  byId('categories-status').textContent = `Categoria "${result.category.name}" aggiunta`;
});

byId('overrides-list').addEventListener('change', async (event) => {
  const select = event.target.closest('select[data-action="override-category"]');
  if (!select) return;
  await putOverride({ key: select.dataset.key, category: select.value });
  await refreshCategories();
  schedulePostReclassifyRefresh();
});

byId('overrides-list').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action="delete-override"]');
  if (!btn) return;
  await deleteOverride(btn.dataset.key);
  await refreshCategories();
  schedulePostReclassifyRefresh();
});

byId('rule-type').addEventListener('change', (event) => {
  const typeDef = RULE_TYPES.find((t) => t.value === event.target.value);
  if (typeDef) byId('rule-value').placeholder = typeDef.placeholder;
});

byId('add-rule-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = validateRuleInput({
    type: byId('rule-type').value,
    value: byId('rule-value').value,
    category: byId('rule-category').value,
    priority: byId('rule-priority').value,
  });
  if (!result.ok) {
    setFormError('rule-form-error', result.error);
    return;
  }
  setFormError('rule-form-error', '');
  await putRule(result.rule);
  byId('rule-value').value = '';
  await refreshCategories();
  schedulePostReclassifyRefresh();
  byId('categories-status').textContent = `Regola aggiunta per "${result.rule.value}"`;
});

byId('rules-filter').addEventListener('input', () => {
  renderRulesTable(rulesSnapshot, categoriesSnapshot, colorMapSnapshot);
});

byId('rules-list').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const { action, id: rawId } = btn.dataset;
  const id = Number(rawId);

  if (action === 'edit-rule') {
    setFormError('rule-form-error', '');
    editingRuleId = id;
    renderRulesTable(rulesSnapshot, categoriesSnapshot, colorMapSnapshot);
    return;
  }
  if (action === 'cancel-rule') {
    setFormError('rule-form-error', '');
    editingRuleId = null;
    renderRulesTable(rulesSnapshot, categoriesSnapshot, colorMapSnapshot);
    return;
  }
  if (action === 'save-rule') {
    const row = btn.closest('tr');
    const result = validateRuleInput({
      type: row.querySelector('[data-field="type"]').value,
      value: row.querySelector('[data-field="value"]').value,
      category: row.querySelector('[data-field="category"]').value,
      priority: row.querySelector('[data-field="priority"]').value,
    });
    if (!result.ok) {
      setFormError('rule-form-error', result.error);
      return;
    }
    setFormError('rule-form-error', '');
    editingRuleId = null;
    await putRule({ id, ...result.rule });
    await refreshCategories();
    schedulePostReclassifyRefresh();
    byId('categories-status').textContent = `Regola aggiornata per "${result.rule.value}"`;
    return;
  }
  if (action === 'delete-rule') {
    setFormError('rule-form-error', '');
    if (editingRuleId === id) editingRuleId = null;
    await deleteRule(id);
    await refreshCategories();
    schedulePostReclassifyRefresh();
    byId('categories-status').textContent = 'Regola eliminata';
  }
});

// ---------------------------------------------------------------------------------------
// "Esplora" (spec B5, "Vista Esplora"). The URL hash is the state: the form writes it, and
// every redraw reads it back, so a search can be bookmarked and the back button works.

/** Wait after a keystroke in a text field before searching. */
const EXPLORE_TYPING_DELAY_MS = 250;

/** Byte order mark in front of the CSV: spreadsheet programs then read it as UTF-8. */
const CSV_BOM = String.fromCharCode(0xfeff);

/** What the last redraw showed: the state, every result in display order, the totals. */
let exploreSnapshot = { state: parseExploreHash(''), sessions: [], totals: { totalSec: 0, count: 0 } };
/** "Personalizzato" picked before any date is typed: nothing in the hash says so. */
let exploreCustomPeriod = false;
let exploreTypingTimer = null;
/** Overrides of "cambia categoria a tutti" waiting for "Conferma". */
let pendingRecategorize = null;
/** Groups the user opened, by `<groupBy>:<key>`, kept open across redraws. */
const openExploreGroups = new Set();

function exploreInput(id) {
  return byId(`explore-${id}`);
}

/** An integer typed in `input` within [min, max], or null. */
function integerOf(input, min, max) {
  const raw = input.value.trim();
  if (raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** The view state the form describes. */
function readExploreForm() {
  const period = exploreInput('period').value;
  const custom = period === 'personalizzato';
  exploreCustomPeriod = custom;
  const text = (id) => exploreInput(id).value.trim() || null;
  const minutes = Number(exploreInput('min-duration').value.trim() || NaN);
  return {
    filters: {
      ...defaultFilters(),
      text: text('q'),
      period: custom || !period ? null : period,
      from: custom ? exploreInput('from').value || null : null,
      to: custom ? exploreInput('to').value || null : null,
      device: exploreInput('device').value || null,
      type: exploreInput('type').value || null,
      category: exploreInput('category').value || null,
      site: text('site'),
      channel: text('channel'),
      hourFrom: integerOf(exploreInput('hour-from'), 0, 23),
      hourTo: integerOf(exploreInput('hour-to'), 1, 24),
      minDurationSec: Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes * 60) : null,
    },
    groupBy: exploreInput('group').value,
    sortBy: exploreInput('sort').value,
    sortDir: exploreInput('dir').value,
  };
}

/**
 * Writes `value` into a form control. The field the user is typing in is left alone while
 * a search is pending or when it already says the same (a trailing space, ...); a hash
 * changed from elsewhere (back button, address bar) still replaces it.
 */
function setControl(control, value) {
  const typing = control === document.activeElement && control.tagName === 'INPUT';
  if (typing && (exploreTypingTimer !== null || control.value.trim() === value)) return;
  if (control.value !== value) control.value = value;
}

function fillSelect(select, options, value) {
  buildSelectOptions(select, options, value);
  select.value = options.some((o) => o.value === value) ? value : options[0]?.value ?? '';
}

function fillDatalist(id, values) {
  byId(id).replaceChildren(
    ...values.map((value) => {
      const option = element('option');
      option.value = value;
      return option;
    }),
  );
}

/** Shows `state` in the form; `categories` and `sessions` fill the menus and suggestions. */
function writeExploreForm(state, categories, sessions) {
  const { filters } = state;
  setControl(exploreInput('q'), filters.text ?? '');
  const custom = !filters.period && (filters.from || filters.to || exploreCustomPeriod);
  setControl(exploreInput('period'), filters.period ?? (custom ? 'personalizzato' : ''));
  byId('explore-from-field').hidden = !custom;
  byId('explore-to-field').hidden = !custom;
  setControl(exploreInput('from'), filters.from ?? '');
  setControl(exploreInput('to'), filters.to ?? '');
  setControl(exploreInput('device'), filters.device ?? '');
  setControl(exploreInput('type'), filters.type ?? '');
  const categoryNames = categories.map((c) => c.name);
  if (filters.category && !categoryNames.includes(filters.category)) categoryNames.push(filters.category);
  fillSelect(
    exploreInput('category'),
    [{ value: '', label: 'Tutte' }, ...categoryNames.map((name) => ({ value: name, label: name }))],
    filters.category ?? '',
  );
  setControl(exploreInput('site'), filters.site ?? '');
  setControl(exploreInput('channel'), filters.channel ?? '');
  setControl(exploreInput('hour-from'), filters.hourFrom == null ? '' : String(filters.hourFrom));
  setControl(exploreInput('hour-to'), filters.hourTo == null ? '' : String(filters.hourTo));
  const minutes = filters.minDurationSec == null ? '' : String(Math.round((filters.minDurationSec / 60) * 100) / 100);
  setControl(exploreInput('min-duration'), minutes);
  fillSelect(exploreInput('group'), GROUP_BY.map((value) => ({ value, label: GROUP_LABELS[value] })), state.groupBy);
  fillSelect(exploreInput('sort'), SORT_BY.map((value) => ({ value, label: SORT_LABELS[value] })), state.sortBy);
  setControl(exploreInput('dir'), state.sortDir);
  const newCategory = exploreInput('new-category');
  fillSelect(newCategory, categoryOptionsForSelect(categories), newCategory.value);

  const sites = new Set();
  const channels = new Set();
  for (const s of sessions) {
    if (s.domain) sites.add(s.domain);
    if (s.yt?.channel) channels.add(s.yt.channel);
  }
  const sorted = (set) => [...set].sort((a, b) => a.localeCompare(b, 'it')).slice(0, 300);
  fillDatalist('explore-site-list', sorted(sites));
  fillDatalist('explore-channel-list', sorted(channels));
}

/** The sessions whose `start` lies in [lo, hi), and the categories, read together. */
function loadExploreData(lo, hi) {
  return db.transaction('r', db.sessions, db.rules, db.overrides, db.meta, async () => {
    const [sessions, rules, overrides, storedCategories] = await Promise.all([
      db.sessions.where('start').between(lo, hi, true, false).toArray(),
      db.rules.toArray(),
      db.overrides.toArray(),
      getMeta(CATEGORIES_META_KEY),
    ]);
    return { sessions, categories: resolveCategories(storedCategories, rules, overrides) };
  });
}

function exploreTable(sessions, colorMap) {
  const table = element('table', { className: 'sessions explore-table' });
  const head = element('tr');
  for (const label of ['Data', 'Orario', 'Durata', 'Dispositivo', 'Tipo', 'Categoria', 'Titolo', 'Sito / canale']) {
    head.append(element('th', { text: label }));
  }
  table.createTHead().append(head);
  const body = table.createTBody();
  for (const session of sessions) {
    const row = resultRow(session);
    const tr = element('tr', { className: 'explore-row' });
    tr.dataset.id = row.id;
    const category = element('td');
    const swatch = element('span', { className: 'swatch' });
    swatch.style.background = resolveCategoryColor(row.category, colorMap);
    category.append(swatch, row.category);
    const title = element('td', { className: 'explore-title' });
    if (row.href) {
      // A click opens the page in a new tab (spec B5, "clic su un elemento per aprire la pagina").
      const link = element('a', { text: row.title || row.href, title: row.href });
      link.href = row.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      title.append(link);
    } else {
      title.append(row.title);
    }
    if (row.background) title.append(element('span', { className: 'tag', text: 'in sottofondo' }));
    if (row.estimated) title.append(element('span', { className: 'tag', text: 'stimata' }));
    tr.append(
      element('td', { className: 'time', text: row.day }),
      element('td', { className: 'time', text: row.time }),
      element('td', { className: 'number', text: formatDuration(row.durationSec) }),
      element('td', { text: row.device }),
      element('td', { text: row.type }),
      category,
      title,
      element('td', { text: row.where }),
    );
    body.append(tr);
  }
  const wrap = element('div', { className: 'table-wrap' });
  wrap.append(table);
  return wrap;
}

function truncationNote(shown, total) {
  return `Mostrate le prime ${shown} sessioni di ${total}: le esportazioni le contengono tutte.`;
}

function renderExploreResults(arranged, state, colorMap) {
  const container = byId('explore-results');
  const truncated = byId('explore-truncated');
  const searchHref = exploreStateToSearchUrl(state);
  byId('explore-open-advanced').href = searchHref;
  byId('explore-empty').hidden = arranged.sessions.length > 0;
  truncated.hidden = true;
  if (state.groupBy === 'nessuno') {
    const shown = arranged.sessions.slice(0, ROWS_SHOWN);
    container.replaceChildren(...(shown.length > 0 ? [exploreTable(shown, colorMap)] : []));
    if (shown.length < arranged.sessions.length) {
      const fullLink = element('a', { text: 'Apri tutti i risultati in Archivio video ↗' });
      fullLink.href = searchHref;
      truncated.replaceChildren(`${truncationNote(shown.length, arranged.sessions.length)} `, fullLink);
      truncated.hidden = false;
    }
    return;
  }
  container.replaceChildren(
    ...arranged.groups.map((group) => {
      const details = element('details', { className: 'explore-group' });
      const openKey = `${state.groupBy}:${group.key}`;
      details.dataset.key = group.key;
      const summary = element('summary');
      summary.append(
        element('span', { className: 'explore-group-name', text: groupLabel(state.groupBy, group.key) }),
        element('span', { className: 'explore-group-total', text: formatDuration(group.totalSec) }),
        element('span', {
          className: 'muted explore-group-count',
          text: group.count === 1 ? '1 sessione' : `${group.count} sessioni`,
        }),
      );
      details.append(summary);
      // The table of a group is drawn when it is opened: a few hundred sites stay light.
      const fill = () => {
        if (details.childElementCount > 1) return;
        const shown = group.sessions.slice(0, ROWS_SHOWN);
        details.append(exploreTable(shown, colorMap));
        if (shown.length < group.sessions.length) {
          details.append(element('p', { className: 'muted section-hint', text: truncationNote(shown.length, group.sessions.length) }));
        }
      };
      details.addEventListener('toggle', () => {
        if (details.open) {
          openExploreGroups.add(openKey);
          fill();
        } else openExploreGroups.delete(openKey);
      });
      if (openExploreGroups.has(openKey)) {
        details.open = true;
        fill();
      }
      return details;
    }),
  );
}

async function renderExplore() {
  const state = parseExploreHash(location.hash);
  const status = byId('explore-status');
  try {
    const now = Date.now();
    const { lo, hi } = loadBounds(state.filters, now);
    const { sessions, categories } = await loadExploreData(lo, hi);
    const results = filterSessions(sessions, state.filters, { now });
    const totals = totalsOf(results);
    const arranged = arrangeResults(results, state);
    exploreSnapshot = { state, sessions: arranged.sessions, totals };

    writeExploreForm(state, categories, sessions);
    const total = byId('explore-total');
    total.textContent = formatDuration(totals.totalSec);
    total.dataset.totalSec = String(totals.totalSec);
    const count = byId('explore-count');
    count.textContent = String(totals.count);
    count.dataset.count = String(totals.count);
    renderExploreResults(arranged, state, buildColorMap(categories));
    byId('explore-recategorize').disabled = totals.count === 0;
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

const refreshExplore = createRefresher('esplora', renderExplore);

function hideRecategorizeConfirm() {
  pendingRecategorize = null;
  byId('explore-confirm').hidden = true;
}

/** Puts the form's state in the URL (without a new history entry) and redraws. */
function applyExploreForm() {
  clearTimeout(exploreTypingTimer);
  exploreTypingTimer = null;
  hideRecategorizeConfirm();
  const hash = `#${exploreHash(readExploreForm())}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  return refreshExplore();
}

byId('explore-form').addEventListener('input', (event) => {
  clearTimeout(exploreTypingTimer);
  if (event.target.matches('select, input[type="date"]')) {
    applyExploreForm();
    return;
  }
  exploreTypingTimer = setTimeout(applyExploreForm, EXPLORE_TYPING_DELAY_MS);
});

byId('explore-form').addEventListener('submit', (event) => {
  event.preventDefault();
  applyExploreForm();
});

byId('explore-reset').addEventListener('click', () => {
  exploreCustomPeriod = false;
  const state = { ...parseExploreHash(location.hash), filters: defaultFilters() };
  hideRecategorizeConfirm();
  history.replaceState(null, '', `#${exploreHash(state)}`);
  refreshExplore();
});

/** Hands `text` to the browser as a file named `name`. */
function downloadText(text, type, name) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = element('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Brings the results up to date with what is typed, then exports them. */
async function exportResults(kind) {
  if (exploreTypingTimer !== null) await applyExploreForm();
  const { state, sessions, totals } = exploreSnapshot;
  const now = Date.now();
  if (kind === 'csv') {
    downloadText(CSV_BOM + sessionsToCsv(sessions), 'text/csv;charset=utf-8', exportFileName('csv', now));
  } else if (kind === 'llm') {
    downloadText(sessionsToLlmText(sessions, { state, totals, now }), 'text/plain;charset=utf-8', exportFileName('txt', now));
  } else {
    downloadText(sessionsToJson(sessions, { state, totals, now }), 'application/json', exportFileName('json', now));
  }
  const format = kind === 'llm' ? 'testo per LLM' : kind.toUpperCase();
  byId('explore-status').textContent = `Esportate ${sessions.length} sessioni in ${format}`;
}

byId('explore-export-csv').addEventListener('click', () => exportResults('csv'));
byId('explore-export-json').addEventListener('click', () => exportResults('json'));
byId('explore-export-llm').addEventListener('click', () => exportResults('llm'));

byId('explore-recategorize-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (exploreTypingTimer !== null) await applyExploreForm();
  const category = exploreInput('new-category').value;
  const { sessions } = exploreSnapshot;
  if (!category || sessions.length === 0) return;
  const { overrides, skipped } = bulkCategoryOverrides(sessions, category);
  if (overrides.length === 0) {
    byId('explore-status').textContent = 'Nessuna di queste sessioni ha un indirizzo da correggere.';
    return;
  }
  pendingRecategorize = { overrides, skipped, category };
  const pages = overrides.length === 1 ? '1 pagina' : `${overrides.length} pagine`;
  byId('explore-confirm-text').textContent =
    `Assegnare la categoria "${category}" a ${pages} (${sessions.length} sessioni)? ` +
    'Le correzioni si possono togliere dalla vista Categorie.';
  byId('explore-confirm').hidden = false;
});

byId('explore-confirm-no').addEventListener('click', hideRecategorizeConfirm);

byId('explore-confirm-yes').addEventListener('click', async () => {
  const pending = pendingRecategorize;
  hideRecategorizeConfirm();
  if (!pending) return;
  // One transaction: the service worker hears of it once and reclassifies the past (B4).
  await db.transaction('rw', db.overrides, () => db.overrides.bulkPut(pending.overrides));
  schedulePostReclassifyRefresh('esplora', refreshExplore);
  const pages = pending.overrides.length === 1 ? '1 pagina' : `${pending.overrides.length} pagine`;
  const skipped = pending.skipped > 0 ? `; ${pending.skipped} sessioni senza indirizzo non modificate` : '';
  byId('explore-status').textContent = `Categoria "${pending.category}" assegnata a ${pages}${skipped}`;
});

// ---------------------------------------------------------------------------------------
// "Impostazioni" (spec B5): the "Sincronizzazioni" section, the state of the two sources of
// phone data (B3a, B3b) as their sync modules store it in `meta`; then the B7 sections.

function loadSyncMeta() {
  return db.transaction('r', db.meta, async () => {
    const values = await Promise.all(SYNC_META_KEYS.map((key) => getMeta(key)));
    return Object.fromEntries(SYNC_META_KEYS.map((key, i) => [key, values[i]]));
  });
}

function renderSyncSource(source) {
  const card = element('article', { className: 'sync-source' });
  card.dataset.source = source.key;
  const head = element('div', { className: 'sync-source-head' });
  head.append(element('h4', { text: source.name }), element('span', { className: 'muted', text: `letta ${source.schedule}` }));
  const last = element('p', { className: 'sync-last' });
  last.append('Ultima lettura: ', element('strong', { className: 'sync-last-value', text: source.lastRead }));
  card.append(head, last);
  for (const line of source.details) card.append(element('p', { className: 'sync-detail muted', text: line }));
  for (const line of source.warnings) {
    const warning = element('p', { className: 'sync-warning', text: line });
    warning.setAttribute('role', 'alert');
    card.append(warning);
  }
  return card;
}

async function renderSettings() {
  const status = byId('settings-status');
  try {
    const [meta, paused, backfillMeta, hubPush] = await Promise.all([
      loadSyncMeta(),
      getMeta('paused'),
      getMeta(BACKFILL_META_KEY),
      getMeta(HUB_PUSH_META_KEY),
    ]);
    byId('sync-sources').replaceChildren(...syncSources(meta, Date.now()).map(renderSyncSource));
    byId('sync-note').textContent = OTHER_COMPUTERS_NOTE;
    // The local archive (PLAN.md task M10.1): when it last received the sessions.
    byId('hub-push-line').textContent = hubPushText(hubPush);
    renderBackfillState(backfillMeta);
    renderPauseState(paused);
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

const refreshSettings = createRefresher('impostazioni', renderSettings);

// "Importa dati passati" (spec A2, PLAN.md task M9.4): this PC's Chrome history read again
// on demand (M9.1), and the Google Takeout files the owner chooses, read and recognised
// here (M9.2) and imported by the service worker (M9.3). The files never leave the page
// except as events sent to the service worker.

let backfillRunning = false;

function renderBackfillState(backfill) {
  const view = backfillView(backfill);
  const state = byId('backfill-state');
  state.replaceChildren(...view.lines.map((line) => element('p', { text: line })));
  state.dataset.state = backfill?.state ?? 'none';
  state.dataset.total = String(Number.isFinite(backfill?.total) ? backfill.total : 0);
  byId('backfill-run').disabled = backfillRunning || view.running;
}

byId('backfill-run').addEventListener('click', async () => {
  const status = byId('backfill-status');
  backfillRunning = true;
  byId('backfill-run').disabled = true;
  status.textContent = 'Lettura della cronologia di Chrome in corso…';
  try {
    const result = await askServiceWorker({ type: BACKFILL_RUN_MESSAGE });
    status.textContent = result.added === 1 ? 'Fatto: 1 visita nuova.' : `Fatto: ${result.added ?? 0} visite nuove.`;
  } catch (error) {
    status.textContent = `Impossibile leggere la cronologia: ${error?.message ?? error}`;
  } finally {
    backfillRunning = false;
    await refreshSettings();
  }
});

/** The rows of the files chosen last, with their events (takeout-model.js). */
let takeoutRows = [];
let takeoutImporting = false;

/** A file's row: refused for its size, listed without reading, or read and recognised. */
async function takeoutFileRow(file) {
  const name = file.webkitRelativePath || file.name;
  if (isTooLarge(file.size)) return tooLargeRow(name, file.size);
  if (!isReadableName(file.name)) return unreadRow(name);
  return fileRow(name, await file.text());
}

function renderTakeoutTable(rows) {
  byId('takeout-table').tBodies[0].replaceChildren(
    ...rows.map((row) => {
      const tr = element('tr');
      tr.dataset.kind = row.kind;
      tr.classList.toggle('unrecognised', !row.recognised);
      const kind = element('td', { className: 'kind', text: row.kindLabel });
      if (row.message) kind.append(element('span', { className: 'takeout-message', text: row.message }));
      const records = element('td', { className: 'number', text: row.records === null ? '–' : String(row.records) });
      records.dataset.records = String(row.records ?? '');
      tr.append(element('td', { className: 'name', text: row.name }), kind, records, element('td', { className: 'range', text: row.range }));
      return tr;
    }),
  );
  byId('takeout-table-wrap').hidden = rows.length === 0;
  byId('takeout-actions').hidden = rows.length === 0;
  byId('takeout-import').disabled = takeoutImporting || importableEvents(rows).length === 0;
}

async function chooseTakeoutFiles(input) {
  const files = [...input.files];
  input.value = '';
  if (files.length === 0 || takeoutImporting) return;
  const status = byId('takeout-read-status');
  byId('takeout-result').replaceChildren();
  byId('takeout-progress').hidden = true;
  status.textContent = files.length === 1 ? 'Lettura di 1 file…' : `Lettura di ${files.length} file…`;
  const rows = [];
  for (const file of files) {
    try {
      rows.push(await takeoutFileRow(file));
    } catch (error) {
      rows.push({ ...unreadRow(file.webkitRelativePath || file.name), message: `Impossibile leggere il file: ${error?.message ?? error}` });
    }
  }
  takeoutRows = rows;
  renderTakeoutTable(rows);
  const count = importableEvents(rows).length;
  const recognised = rows.filter((row) => row.recognised).length;
  status.textContent =
    count === 0
      ? 'Nessun file riconosciuto con dati da importare.'
      : `${recognised === 1 ? '1 file riconosciuto' : `${recognised} file riconosciuti`}, ${count} elementi da importare.`;
}

byId('takeout-files').addEventListener('change', (event) => chooseTakeoutFiles(event.target));
byId('takeout-folder').addEventListener('change', (event) => chooseTakeoutFiles(event.target));

function showTakeoutProgress(progress) {
  const view = takeoutProgressView(progress);
  const bar = byId('takeout-progress-bar');
  bar.max = view.max;
  // Without a value the bar shows that work is going on, with no measure.
  if (view.value === null) bar.removeAttribute('value');
  else bar.value = view.value;
  byId('takeout-progress-text').textContent = view.text;
  byId('takeout-progress').dataset.state = progress?.state ?? '';
}

function showTakeoutResult(result) {
  const view = takeoutResultView(result);
  const box = byId('takeout-result');
  box.replaceChildren(...view.lines.map((line) => element('p', { text: line })));
  box.dataset.added = String(view.added);
  box.dataset.updated = String(view.updated);
  box.dataset.skipped = String(view.skipped);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === TAKEOUT_PROGRESS_MESSAGE && takeoutImporting) showTakeoutProgress(message);
});

byId('takeout-import').addEventListener('click', async () => {
  const events = importableEvents(takeoutRows);
  if (events.length === 0 || takeoutImporting) return;
  takeoutImporting = true;
  const button = byId('takeout-import');
  button.disabled = true;
  const box = byId('takeout-result');
  box.replaceChildren();
  for (const key of ['added', 'updated', 'skipped']) delete box.dataset[key];
  byId('takeout-progress').hidden = false;
  try {
    // In parts: one message has a size limit that a whole watch history can pass.
    const parts = eventParts(events);
    const importId = crypto.randomUUID();
    for (let i = 0; i < parts.length; i++) {
      showTakeoutProgress({ state: 'sending', done: i, total: parts.length });
      await askServiceWorker({ type: TAKEOUT_PART_MESSAGE, importId, events: parts[i] });
    }
    showTakeoutProgress({ state: 'planning' });
    const result = await askServiceWorker({ type: TAKEOUT_IMPORT_MESSAGE, importId, count: events.length });
    showTakeoutProgress({ state: 'done' });
    showTakeoutResult(result);
  } catch (error) {
    byId('takeout-progress').hidden = true;
    box.replaceChildren(element('p', { text: `Importazione non riuscita: ${error?.message ?? error}` }));
  } finally {
    takeoutImporting = false;
    button.disabled = false;
  }
});

// "Privacy" (spec B7): the blacklist, the "solo dominio" list, file:// and the minimum
// session length. They live in chrome.storage.local, where the service worker reads them
// before every write (shared/privacy.js), not in the database. The form is filled when the
// view opens, not by the refreshes after each write, so what is being typed stays.

function fillPrivacyForm(values) {
  byId('privacy-blacklist').value = values.blacklist;
  byId('privacy-domain-only').value = values.domainOnly;
  byId('privacy-track-file').checked = values.trackFile;
  byId('privacy-min-sec').value = values.minSessionSec;
}

async function loadPrivacyForm() {
  const status = byId('privacy-status');
  try {
    const stored = await chrome.storage.local.get(PRIVACY_SETTINGS_KEY);
    fillPrivacyForm(privacyFormValues(stored[PRIVACY_SETTINGS_KEY]));
    status.textContent = '';
  } catch (error) {
    status.textContent = `Impossibile leggere le impostazioni: ${error?.message ?? error}`;
  }
}

byId('privacy-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = byId('privacy-status');
  const read = readPrivacyForm({
    blacklist: byId('privacy-blacklist').value,
    domainOnly: byId('privacy-domain-only').value,
    trackFile: byId('privacy-track-file').checked,
    minSessionSec: byId('privacy-min-sec').value,
  });
  if (read.error) {
    status.textContent = read.error;
    return;
  }
  try {
    await chrome.storage.local.set({ [PRIVACY_SETTINGS_KEY]: read.settings });
    fillPrivacyForm(privacyFormValues(read.settings));
    status.textContent = 'Impostazioni salvate.';
  } catch (error) {
    status.textContent = `Impossibile salvare: ${error?.message ?? error}`;
  }
});

// "Pausa", "Conservazione" and "Cancellazione dei dati" (spec B7). The pause is the same
// `meta.paused` the popup sets; retention and deletion run in the service worker, which
// also recomputes the summaries and tells the other pages. Every deletion, the retention
// included, is confirmed first in the dialog.

const confirmDialog = byId('confirm-dialog');

/** Shows `text` in the confirmation dialog; resolves to true only for "Conferma". */
function confirmAction(text) {
  byId('confirm-dialog-text').textContent = text;
  confirmDialog.returnValue = '';
  return new Promise((resolve) => {
    // Esc closes it too, with an empty returnValue: that is a "no".
    confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'confirm'), { once: true });
    confirmDialog.showModal();
  });
}

/** Asks the service worker for `message`; resolves to its answer, rejects on `{ ok: false }`. */
async function askServiceWorker(message) {
  const answer = await chrome.runtime.sendMessage(message);
  if (!answer?.ok) throw new Error(answer?.error ?? 'nessuna risposta dal service worker');
  return answer;
}

function renderPauseState(paused, now = Date.now()) {
  const state = byId('pause-state');
  const active = activePause(paused, now);
  state.textContent = pauseStatusText(paused, now);
  state.dataset.paused = String(active !== null);
  byId('pause-resume-settings').disabled = active === null;
}

async function setPause(paused) {
  const buttons = [byId('pause-start'), byId('pause-resume-settings')];
  for (const button of buttons) button.disabled = true;
  try {
    if (paused) await setMeta('paused', paused);
    else await db.meta.delete('paused');
    // The service worker updates the badge and closes or opens the current activity now.
    await chrome.runtime.sendMessage({ type: 'pause-changed' }).catch(() => {});
  } catch (error) {
    byId('pause-state').textContent = `Impossibile cambiare la pausa: ${error?.message ?? error}`;
    return;
  } finally {
    byId('pause-start').disabled = false;
  }
  renderPauseState(await getMeta('paused'));
}

byId('pause-form').addEventListener('submit', (event) => {
  event.preventDefault();
  setPause({ until: pauseUntilForChoice(byId('pause-duration').value, Date.now()) });
});

byId('pause-resume-settings').addEventListener('click', () => setPause(null));

/** Fills the pause and retention controls; called when the view opens, like the privacy form. */
async function loadDataSettings() {
  fillSelect(byId('pause-duration'), PAUSE_CHOICES, byId('pause-duration').value || '1h');
  try {
    const months = await getMeta(RETENTION_META_KEY);
    fillSelect(byId('retention-months'), RETENTION_OPTIONS, retentionFormValue(months));
    byId('retention-text').textContent = retentionText(months, Date.now());
    byId('retention-status').textContent = '';
  } catch (error) {
    byId('retention-status').textContent = `Impossibile leggere le impostazioni: ${error?.message ?? error}`;
  }
}

byId('retention-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = byId('retention-status');
  const months = readRetentionForm(byId('retention-months').value);
  const question = retentionConfirmText(months, Date.now());
  if (question !== null && !(await confirmAction(question))) {
    status.textContent = 'Nessuna modifica.';
    return;
  }
  try {
    await setMeta(RETENTION_META_KEY, months);
    const { removed } = await askServiceWorker({ type: 'retention-changed' });
    byId('retention-text').textContent = retentionText(months, Date.now());
    status.textContent = retentionDoneText(months, removed);
  } catch (error) {
    status.textContent = `Impossibile salvare: ${error?.message ?? error}`;
  }
  refreshAfterDeletion();
});

/** Redraws the view on screen (each refresher does nothing for a hidden view). */
function refreshAfterDeletion() {
  refreshToday();
  refreshPeriod();
  refreshRecap();
  refreshExplore();
  refreshCategories();
  refreshJournal();
  refreshSettings();
}

async function runDeletion(kind, fields) {
  const status = byId('delete-status');
  const request = readDeletion(kind, fields);
  if (request.error) {
    status.textContent = request.error;
    return;
  }
  if (!(await confirmAction(deletionConfirmText(request)))) {
    status.textContent = 'Nessun dato cancellato.';
    return;
  }
  status.textContent = 'Cancellazione in corso…';
  try {
    const { sessions } = await askServiceWorker({ type: 'delete-data', ...request });
    status.textContent = deletionDoneText(request, sessions);
  } catch (error) {
    status.textContent = `Impossibile cancellare: ${error?.message ?? error}`;
  }
  refreshAfterDeletion();
}

byId('delete-day-form').addEventListener('submit', (event) => {
  event.preventDefault();
  runDeletion('day', { day: byId('delete-day').value });
});

byId('delete-range-form').addEventListener('submit', (event) => {
  event.preventDefault();
  runDeletion('range', { from: byId('delete-from').value, to: byId('delete-to').value });
});

byId('delete-all-btn').addEventListener('click', () => runDeletion('all', {}));

// "Backup" (spec B7): the whole database to one JSON file and back. Both run here and not in
// the service worker: the database can grow larger than a runtime message may carry, and
// extension pages open the same database. Importing merges by primary key (the sessions'
// `id`): a stored row is never replaced, so importing the same file twice adds nothing.

/** The primary key of every table, by table name (`sessions: 'id'`, `summaries: 'day'`, ...). */
const BACKUP_KEY_PATHS = Object.fromEntries(db.tables.map((table) => [table.name, table.schema.primKey.keyPath]));

function loadBackupState() {
  return db.transaction('r', db.meta, db.sessions, async () => {
    const [lastBackupAt, oldest] = await Promise.all([getMeta(LAST_BACKUP_META_KEY), db.sessions.orderBy('start').first()]);
    return { lastBackupAt, oldestSessionAt: oldest?.start };
  });
}

/** The reminder line under the navigation bar and the last backup line of "Backup". */
async function renderBackupState() {
  try {
    const state = await loadBackupState();
    const text = backupReminderText(state, Date.now());
    byId('backup-reminder-text').textContent = text ?? '';
    byId('backup-reminder').hidden = text === null;
    byId('backup-last').textContent = lastBackupText(state.lastBackupAt);
  } catch (error) {
    byId('backup-last').textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

/**
 * Stores `meta.lastBackupAt` = `now` and reads every table, in one transaction, so the file
 * holds the database as it is at that instant, the time of this backup included.
 */
function readWholeDatabase(now) {
  return db.transaction('rw', db.tables, async () => {
    await setMeta(LAST_BACKUP_META_KEY, now);
    const rows = await Promise.all(db.tables.map((table) => table.toArray()));
    return Object.fromEntries(db.tables.map((table, i) => [table.name, rows[i]]));
  });
}

byId('backup-export').addEventListener('click', async () => {
  const status = byId('backup-status');
  const button = byId('backup-export');
  button.disabled = true;
  try {
    const now = Date.now();
    const tables = await readWholeDatabase(now);
    const text = JSON.stringify(buildBackup(tables, { now, schemaVersion: db.verno }));
    downloadText(text, 'application/json', backupFileName(now));
    const sessions = tables.sessions.length;
    status.textContent = `Backup esportato: ${sessions === 1 ? '1 sessione' : `${sessions} sessioni`} e tutto il resto del database.`;
    // The service worker takes the reminder badge off now.
    await chrome.runtime.sendMessage({ type: 'backup-changed' }).catch(() => {});
  } catch (error) {
    status.textContent = `Impossibile esportare il backup: ${error?.message ?? error}`;
  } finally {
    button.disabled = false;
  }
  renderBackupState();
});

/**
 * Adds the rows of `tables` (a parsed backup) that are not stored yet, in one transaction.
 * The sessions go through the privacy filter first, like every write (PLAN.md invariant 12);
 * the summaries of the days that received sessions are then computed again from what is
 * stored. Resolves to `{ added, present, days }`: rows added and rows already stored, by
 * table, and those days.
 */
async function importBackup(tables) {
  const stored = await chrome.storage.local.get(PRIVACY_SETTINGS_KEY);
  const privacy = normalizePrivacySettings(stored[PRIVACY_SETTINGS_KEY]);
  const fileTables = { ...tables, sessions: tables.sessions.map((session) => applyPrivacy(session, privacy)).filter(Boolean) };
  return db.transaction('rw', db.tables, async () => {
    const added = {};
    const present = {};
    let addedSessions = [];
    for (const table of db.tables) {
      const keyPath = BACKUP_KEY_PATHS[table.name];
      const rows = fileTables[table.name] ?? [];
      const keys = rows.map((row) => row[keyPath]);
      const found = rows.length > 0 ? await table.bulkGet(keys) : [];
      const storedKeys = new Set(keys.filter((_key, i) => found[i] !== undefined));
      const toAdd = rowsToAdd(table.name, rows, keyPath, storedKeys);
      if (toAdd.length > 0) await table.bulkAdd(toAdd);
      added[table.name] = toAdd.length;
      present[table.name] = rows.filter((row) => storedKeys.has(row[keyPath])).length;
      if (table.name === 'sessions') addedSessions = toAdd;
    }
    const days = [...new Set(addedSessions.map((session) => session.day).filter((day) => typeof day === 'string'))].sort();
    for (const day of days) {
      await db.summaries.put(computeDaySummary(day, await db.sessions.where('day').equals(day).toArray()));
    }
    return { added, present, days };
  });
}

byId('backup-import').addEventListener('click', () => byId('backup-file').click());

byId('backup-file').addEventListener('change', async (event) => {
  const input = event.target;
  const file = input.files?.[0];
  if (!file) return;
  const status = byId('backup-status');
  status.textContent = 'Importazione in corso…';
  try {
    const parsed = parseBackup(await file.text(), BACKUP_KEY_PATHS);
    if (parsed.error) {
      status.textContent = parsed.error;
      return;
    }
    const result = await importBackup(parsed.tables);
    // The service worker tells the other pages, classifies the sessions again with the rules
    // now stored and updates the badge; the import is complete whatever it answers.
    await chrome.runtime.sendMessage({ type: 'backup-changed', imported: true, days: result.days }).catch(() => {});
    status.textContent = importDoneText(result);
  } catch (error) {
    status.textContent = `Impossibile importare il backup: ${error?.message ?? error}`;
  } finally {
    // The same file can be chosen again.
    input.value = '';
  }
  refreshAfterDeletion();
  renderBackupState();
});

// ---------------------------------------------------------------------------------------
// "Diario" (spec B5, row "Diario"; B6, "Quando" and "Esportazione")

/** The day the picker shows: its value when it is a day, yesterday (the last whole day) otherwise. */
function chosenJournalDay() {
  const value = byId('journal-day').value;
  return isDay(value) ? value : shiftDay(localDay(Date.now()), -1);
}

/** The period of "Copia per LLM" and "Esporta" (`{ from, to }`), or null when a date is missing. */
function chosenJournalPeriod() {
  const from = byId('journal-from').value;
  const to = byId('journal-to').value;
  return isDay(from) && isDay(to) ? orderedRange(from, to) : null;
}

/** Makes the period the one day `day`: what choosing a day does. */
function setJournalPeriod(day) {
  byId('journal-from').value = day;
  byId('journal-to').value = day;
}

/**
 * The journals of `days` (oldest first, consecutive), as `journalPlan` says: complete
 * stored journals as they are, the others built now from the sessions and stored. A copy or
 * an export is a request, so today's journal is built for it (spec B6).
 */
async function journalsOf(days) {
  if (days.length === 0) return [];
  const first = days[0];
  const last = days[days.length - 1];
  const [stored, dataDays] = await Promise.all([
    db.journals.where('day').between(first, last, true, true).toArray(),
    db.sessions.where('day').between(first, last, true, true).uniqueKeys(),
  ]);
  const builtAt = Date.now();
  const journals = [];
  for (const step of journalPlan(days, stored, dataDays)) {
    journals.push(step.action === 'build' ? await storeJournal(step.day, builtAt) : step.journal);
  }
  return journals;
}

function showJournal(day, journal, isToday) {
  const text = byId('journal-text');
  text.hidden = !journal;
  text.textContent = journal?.text ?? '';
  let built = '';
  if (journal) built = journalStatusText(journal, day);
  else if (isToday) built = 'Il diario di oggi si genera su richiesta: la giornata non è ancora finita.';
  byId('journal-built').textContent = built;
  byId('journal-empty').hidden = Boolean(journal) || isToday;
  const build = byId('journal-build');
  build.hidden = !isToday;
  build.textContent = journal ? 'Rigenera il diario di oggi' : 'Genera il diario di oggi';
  document.body.dataset.journalDay = day;
}

async function renderJournal() {
  const status = byId('journal-status');
  const today = localDay(Date.now());
  const day = chosenJournalDay();
  const picker = byId('journal-day');
  picker.max = today;
  if (picker.value !== day) picker.value = day;
  byId('journal-next').disabled = day >= today;
  if (!chosenJournalPeriod()) setJournalPeriod(day);
  try {
    // A past day missing its journal gets it now, as the start-up catch-up would; today's
    // waits for "Genera il diario di oggi".
    const journal = day === today ? await db.journals.get(day) : (await journalsOf([day]))[0];
    showJournal(day, journal, day === today);
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

const refreshJournal = createRefresher('diario', renderJournal);

function moveJournalDay(offset) {
  const today = localDay(Date.now());
  let day = shiftDay(chosenJournalDay(), offset);
  if (day > today) day = today;
  byId('journal-day').value = day;
  setJournalPeriod(day);
  refreshJournal();
}

byId('journal-prev').addEventListener('click', () => moveJournalDay(-1));
byId('journal-next').addEventListener('click', () => moveJournalDay(1));
byId('journal-day').addEventListener('change', () => {
  const value = byId('journal-day').value;
  if (isDay(value)) setJournalPeriod(value);
  refreshJournal();
});

byId('journal-build').addEventListener('click', async () => {
  const status = byId('journal-status');
  try {
    const journal = await storeJournal(localDay(Date.now()), Date.now());
    await refreshJournal();
    status.textContent = `Diario di oggi generato alle ${formatClock(journal.builtAt)}`;
  } catch (error) {
    status.textContent = `Impossibile generare il diario: ${error?.message ?? error}`;
  }
});

/** The journals of the chosen period, or null (with a message) when there are none. */
async function periodJournals() {
  const status = byId('journal-status');
  const period = chosenJournalPeriod();
  if (!period) {
    status.textContent = 'Scegli la data di inizio e quella di fine.';
    return null;
  }
  const journals = await journalsOf(daysInRange(period.from, period.to));
  // Building may have given the day on screen its journal.
  await refreshJournal();
  if (journals.length === 0) {
    status.textContent = 'Nessun diario in questo periodo.';
    return null;
  }
  return { period, journals };
}

byId('journal-copy').addEventListener('click', async () => {
  const status = byId('journal-status');
  try {
    const found = await periodJournals();
    if (!found) return;
    const { journals } = found;
    await navigator.clipboard.writeText(llmText(journals.map((journal) => journal.text)));
    status.textContent =
      journals.length === 1
        ? `Copiato negli appunti il diario del ${journals[0].day}`
        : `Copiati negli appunti ${journals.length} diari`;
  } catch (error) {
    status.textContent = `Impossibile copiare: ${error?.message ?? error}`;
  }
});

byId('journal-period-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = byId('journal-status');
  try {
    if (byId('journal-format').value === 'json') {
      const period = chosenJournalPeriod();
      if (!period) {
        status.textContent = 'Scegli la data di inizio e quella di fine.';
        return;
      }
      const [sessions, summaries] = await Promise.all([
        db.sessions.where('day').between(period.from, period.to, true, true).toArray(),
        db.summaries.where('day').between(period.from, period.to, true, true).toArray(),
      ]);
      const text = journalJsonExport({ ...period, sessions, summaries, now: Date.now() });
      downloadText(text, 'application/json', journalFileName(period.from, period.to, 'json'));
      status.textContent = `Esportate ${sessions.length} sessioni e ${summaries.length} riepiloghi in JSON`;
      return;
    }
    const found = await periodJournals();
    if (!found) return;
    const { period, journals } = found;
    const text = concatJournals(journals.map((journal) => journal.text));
    downloadText(text, 'text/markdown;charset=utf-8', journalFileName(period.from, period.to, 'md'));
    status.textContent = journals.length === 1 ? 'Esportato 1 diario' : `Esportati ${journals.length} diari`;
  } catch (error) {
    status.textContent = `Impossibile esportare: ${error?.message ?? error}`;
  }
});

// ---------------------------------------------------------------------------------------
// "Recap" (yearly & multi-year summary, persistent channels, monthly LLM exports)

let recapSnapshot = null;
let recapMonthlyChart = null;
let recapChartSeconds = [];

function navigateRecap(scope) {
  const query = recapQuery(scope);
  location.hash = query ? `#recap?${query}` : '#recap';
}

function loadRecapData(scope) {
  return db.transaction('r', db.sessions, db.meta, db.rules, db.overrides, async () => {
    const [sessionDays, sessions, storedCategories, rules, overrides] = await Promise.all([
      db.sessions.orderBy('day').uniqueKeys(),
      scope === 'all'
        ? db.sessions.toArray()
        : db.sessions.where('day').between(`${scope}-01-01`, `${scope}-12-31`, true, true).toArray(),
      getMeta(CATEGORIES_META_KEY),
      db.rules.toArray(),
      db.overrides.toArray(),
    ]);
    const colorMap = buildColorMap(resolveCategories(storedCategories, rules, overrides));
    return { years: availableYears(sessionDays), sessions, colorMap };
  });
}

function renderRecapScopePicker(years, activeScope) {
  const select = byId('recap-scope');
  const options = [{ value: 'all', label: 'Tutti gli anni' }, ...years.map((y) => ({ value: y, label: y }))];
  if (activeScope !== 'all' && !years.includes(activeScope)) {
    options.push({ value: activeScope, label: activeScope });
  }
  select.replaceChildren(
    ...options.map(({ value, label }) => {
      const opt = element('option', { text: label });
      opt.value = value;
      return opt;
    }),
  );
  select.value = activeScope;
}

function renderRecapStats(recap) {
  const total = byId('recap-stat-total');
  total.textContent = formatDuration(recap.totals.totalSec);
  total.dataset.sec = String(recap.totals.totalSec);
  renderEstimatedNote('recap-stat-estimated', includeEstimates ? recap.totals.estimatedSec : 0);

  const daysText = recap.coverage.activeDays === 1 ? '1 giorno' : `${recap.coverage.activeDays} giorni`;
  const monthsText = recap.coverage.activeMonths === 1 ? '1 mese' : `${recap.coverage.activeMonths} mesi`;
  const activity = byId('recap-stat-activity');
  activity.textContent = `${daysText} · ${monthsText}`;
  activity.dataset.days = String(recap.coverage.activeDays);
  activity.dataset.months = String(recap.coverage.activeMonths);

  const yt = byId('recap-stat-youtube');
  const videoCount = recap.totals.youtubeVideos + recap.totals.youtubeShorts;
  yt.textContent = `${videoCount} video`;
  yt.dataset.videos = String(recap.totals.youtubeVideos);
  yt.dataset.shorts = String(recap.totals.youtubeShorts);
  const ytTime = byId('recap-stat-yt-time');
  ytTime.hidden = videoCount === 0 && recap.totals.youtubeSec === 0;
  ytTime.textContent = `${formatDuration(recap.totals.youtubeSec)} guardati${
    recap.totals.youtubeShorts > 0 ? ` · ${recap.totals.youtubeShorts} Shorts` : ''
  }`;

  const chSearch = byId('recap-stat-channels-searches');
  const chText = recap.totals.uniqueChannels === 1 ? '1 canale' : `${recap.totals.uniqueChannels} canali`;
  const srText = recap.totals.totalSearches === 1 ? '1 ricerca' : `${recap.totals.totalSearches} ricerche`;
  chSearch.textContent = `${chText} · ${srText}`;
}

function renderRecapMonthlyChart(recap, colorMap) {
  const stack = monthlyCategoryStack(recap.months, colorMap, { singleYear: recap.scope !== 'all' });
  const empty = stack.datasets.length === 0;
  byId('recap-monthly-chart-box').hidden = empty;
  byId('recap-monthly-empty').hidden = !empty;
  if (empty) return;

  const toHours = (values) => values.map((s) => Math.round((s / 3600) * 10) / 10);
  const datasets = stack.datasets.map((ds) => ({
    label: ds.category,
    data: toHours(ds.sec),
    backgroundColor: ds.color,
  }));
  recapChartSeconds = stack.datasets.map((ds) => ds.sec);

  if (recapMonthlyChart) {
    recapMonthlyChart.data.labels = stack.labels;
    recapMonthlyChart.data.datasets = datasets;
    recapMonthlyChart.update();
    return;
  }
  recapMonthlyChart = new Chart(byId('recap-monthly-chart'), {
    type: 'bar',
    data: { labels: stack.labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: true, position: 'bottom' },
        tooltip: {
          callbacks: {
            label: (item) =>
              `${item.dataset.label}: ${formatDuration(recapChartSeconds[item.datasetIndex]?.[item.dataIndex])}`,
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: {}, grid: { display: false } },
        y: { stacked: true, beginAtZero: true, title: { display: true, text: 'ore' }, ticks: {}, grid: {} },
      },
    },
  });
  applyChartTheme(recapMonthlyChart);
  recapMonthlyChart.update();
}

function renderRecapYearsTable(recap) {
  const body = byId('recap-years-body');
  const empty = recap.years.length === 0;
  byId('recap-years-table').hidden = empty;
  byId('recap-years-empty').hidden = !empty;
  if (empty) {
    body.replaceChildren();
    return;
  }
  body.replaceChildren(
    ...recap.years.map((y) => {
      const tr = element('tr');
      tr.dataset.year = y.year;
      const yearCell = element('td');
      const btn = element('button', { className: 'recap-year-btn', text: y.year });
      btn.type = 'button';
      btn.dataset.action = 'open-year';
      btn.dataset.year = y.year;
      yearCell.append(btn);
      tr.append(
        yearCell,
        element('td', { className: 'number', text: String(y.activeMonths) }),
        element('td', { className: 'number', text: formatDuration(y.totalSec) }),
        element('td', { className: 'number', text: `${y.videos + y.shorts} (${formatDuration(y.youtubeSec)})` }),
        element('td', { className: 'number', text: String(y.uniqueChannels) }),
        element('td', { className: 'number', text: String(y.searches) }),
        element('td', { text: y.topCategory }),
        element('td', { text: y.topChannel || '–' }),
      );
      return tr;
    }),
  );
}

function renderRecapRanking(id, items, emptyText) {
  const list = byId(id);
  if (items.length === 0) {
    list.replaceChildren(element('li', { className: 'empty', text: emptyText }));
    return;
  }
  list.replaceChildren(
    ...items.map(({ name, detail, value, title }) => {
      const li = element('li');
      const nameNode = element('span', { className: 'name', text: name, title: title || name });
      if (detail) {
        nameNode.append(' ', element('span', { className: 'detail', text: detail }));
      }
      li.append(nameNode, element('span', { className: 'time', text: value }));
      return li;
    }),
  );
}

function renderRecapMonthsTable(recap) {
  const body = byId('recap-months-body');
  const empty = recap.months.length === 0;
  byId('recap-months-table').hidden = empty;
  byId('recap-months-empty').hidden = !empty;
  if (empty) {
    body.replaceChildren();
    return;
  }
  // Show newest months first in the table; exports keep chronological order.
  const newestFirst = [...recap.months].reverse();
  body.replaceChildren(
    ...newestFirst.map((m) => {
      const tr = element('tr');
      tr.dataset.ym = m.ym;
      const topCh = m.topChannels
        .slice(0, 3)
        .map((c) => `${c.channel} (${c.videos})`)
        .join(', ');
      const actionsTd = element('td');
      const actions = element('div', { className: 'recap-month-actions' });
      const copyBtn = element('button', { className: 'btn', text: 'Copia LLM' });
      copyBtn.type = 'button';
      copyBtn.dataset.action = 'copy-month';
      copyBtn.dataset.ym = m.ym;
      const dlBtn = element('button', { className: 'btn', text: '.md' });
      dlBtn.type = 'button';
      dlBtn.dataset.action = 'download-month';
      dlBtn.dataset.ym = m.ym;
      actions.append(copyBtn, dlBtn);
      actionsTd.append(actions);

      tr.append(
        element('td', { className: 'time', text: m.label }),
        element('td', { className: 'number', text: String(m.activeDays) }),
        element('td', { className: 'number', text: formatDuration(m.totalSec) }),
        element('td', { className: 'number', text: String(m.videos + m.shorts) }),
        element('td', { className: 'number', text: String(m.searches) }),
        element('td', { className: 'recap-month-channels', text: topCh || '–' }),
        actionsTd,
      );
      return tr;
    }),
  );
}

async function renderRecap() {
  const status = byId('recap-status');
  const { scope } = parseRecapQuery(currentQuery());
  try {
    const { years, sessions, colorMap } = await loadRecapData(scope);
    const recap = computeRecap(sessions, { scope, includeEstimates });
    recapSnapshot = recap;

    renderRecapScopePicker(years, scope);
    byId('recap-open-search').href = scope === 'all' ? 'search.html' : `search.html?year=${encodeURIComponent(scope)}`;
    byId('recap-coverage').textContent = coverageText(recap.coverage);
    renderRecapStats(recap);
    renderRecapMonthlyChart(recap, colorMap);
    renderRecapYearsTable(recap);
    renderRecapRanking(
      'recap-persistent-channels',
      recap.persistentChannels.map((c) => ({
        name: c.channel,
        detail: `${c.videos} video`,
        value: `${c.activeMonths} ${c.activeMonths === 1 ? 'mese' : 'mesi'}`,
        title: c.sampleTitles.join(' | '),
      })),
      'Nessun canale YouTube registrato.',
    );
    renderRecapRanking(
      'recap-top-channels',
      recap.topChannels.map((c) => ({
        name: c.channel,
        detail: formatDuration(c.sec),
        value: `${c.videos} video`,
        title: c.sampleTitles.join(' | '),
      })),
      'Nessun canale YouTube registrato.',
    );
    renderRecapRanking(
      'recap-top-sites',
      recap.topSites.slice(0, 12).map((s) => ({
        name: s.domain,
        detail: `${s.visits} visite`,
        value: formatDuration(s.sec),
        title: s.sampleTitles.join(' | '),
      })),
      'Nessun sito (oltre a YouTube e ricerche).',
    );
    renderRecapRanking(
      'recap-top-searches',
      recap.topSearches.slice(0, 15).map((s) => ({
        name: s.query,
        detail: s.engine === 'youtube' ? 'YouTube' : s.engine,
        value: s.count > 1 ? `×${s.count}` : '1',
      })),
      'Nessuna ricerca registrata.',
    );
    renderRecapMonthsTable(recap);

    const hasData = recap.coverage.totalSessions > 0;
    byId('recap-copy-llm').disabled = !hasData;
    byId('recap-export-md').disabled = !hasData;
    byId('recap-export-pack').disabled = !hasData;
    status.textContent = updatedStatusText();
  } catch (error) {
    status.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
  }
}

const refreshRecap = createRefresher('recap', renderRecap);

byId('recap-scope').addEventListener('change', (event) => {
  navigateRecap(event.target.value);
});

byId('recap-years-body').addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-action="open-year"]');
  if (!btn) return;
  navigateRecap(btn.dataset.year);
});

byId('recap-copy-llm').addEventListener('click', async () => {
  if (!recapSnapshot) return;
  const status = byId('recap-status');
  try {
    await navigator.clipboard.writeText(buildRecapLlmText(recapSnapshot));
    status.textContent = 'Sintesi copiata negli appunti per LLM';
  } catch (error) {
    status.textContent = `Impossibile copiare: ${error?.message ?? error}`;
  }
});

byId('recap-export-md').addEventListener('click', () => {
  if (!recapSnapshot) return;
  const text = buildRecapLlmText(recapSnapshot);
  downloadText(text, 'text/markdown;charset=utf-8', recapFileName(recapSnapshot.scope, 'summary', 'md'));
  byId('recap-status').textContent = 'Sintesi Markdown esportata';
});

byId('recap-export-pack').addEventListener('click', () => {
  if (!recapSnapshot) return;
  const text = buildMonthlyPackJson(recapSnapshot, { now: Date.now() });
  downloadText(text, 'application/json', recapFileName(recapSnapshot.scope, 'pack', 'json'));
  byId('recap-status').textContent = `Pacchetto mensile esportato (${recapSnapshot.months.length} mesi)`;
});

byId('recap-months-body').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn || !recapSnapshot) return;
  const monthData = recapSnapshot.months.find((m) => m.ym === btn.dataset.ym);
  if (!monthData) return;
  const status = byId('recap-status');
  if (btn.dataset.action === 'copy-month') {
    try {
      await navigator.clipboard.writeText(buildMonthLlmText(monthData));
      status.textContent = `Dossier di ${monthData.label} copiato per LLM`;
    } catch (error) {
      status.textContent = `Impossibile copiare: ${error?.message ?? error}`;
    }
  } else if (btn.dataset.action === 'download-month') {
    downloadText(
      buildMonthLlmText(monthData),
      'text/markdown;charset=utf-8',
      recapFileName(monthData.ym, 'month', 'md'),
    );
    status.textContent = `Dossier di ${monthData.label} esportato`;
  }
});

// ---------------------------------------------------------------------------------------
// Start-up

window.addEventListener('hashchange', showCurrentView);

// The service worker's announcement after a write (spec B5, "Aggiornamento automatico").
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'data-changed') return;
  if (message.day === localDay(Date.now())) refreshToday();
  if (shownPeriodDays.has(message.day)) refreshPeriod();
  refreshExplore();
  refreshCategories();
  if (message.day === document.body.dataset.journalDay) refreshJournal();
  refreshSettings();
  renderBackupState();
});

setInterval(() => {
  renderBackupState();
  if (currentView() === 'oggi') refreshToday();
  else if (currentView() === 'settimana') refreshPeriod();
  else if (currentView() === 'esplora') refreshExplore();
  else if (currentView() === 'categorie') refreshCategories();
  else if (currentView() === 'diario') refreshJournal();
  else if (currentView() === 'impostazioni') refreshSettings();
}, SAFETY_REFRESH_MS);

// Light, dark, or system theme: synced across Dashboard, Archivio video, and Popup.
function updateChartsTheme() {
  if (hourChart) hourChart.data.datasets[0].backgroundColor = accentColor();
  if (periodYtHourChart) {
    periodYtHourChart.data.datasets[0].backgroundColor = accentColor();
    periodYtHourChart.data.datasets[1].backgroundColor = mutedBarColor();
  }
  for (const chart of [categoryChart, hourChart, periodCategoryChart, periodYtHourChart, recapMonthlyChart]) {
    if (!chart) continue;
    applyChartTheme(chart);
    chart.update();
  }
}

const themeToggleBtn = byId('theme-toggle');
const themeSelect = byId('theme-select');
const themeController = initPageTheme({
  onChange({ mode, prefersDark }) {
    const view = themeButtonView(mode, prefersDark);
    if (themeToggleBtn) {
      themeToggleBtn.textContent = view.text;
      themeToggleBtn.title = view.title;
      themeToggleBtn.setAttribute('aria-label', view.title);
    }
    if (themeSelect && themeSelect.value !== mode) {
      themeSelect.value = mode;
    }
    updateChartsTheme();
  },
});

themeToggleBtn?.addEventListener('click', () => themeController.toggle());
themeSelect?.addEventListener('change', () => themeController.setMode(themeSelect.value));

showCurrentView();
