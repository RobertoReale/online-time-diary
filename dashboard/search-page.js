// Everything-style Video Archive & Search page UI controller (dashboard/search.html).
// Pure DOM construction (never innerHTML with user data), virtualized scrolling for 100k+ items,
// sidebar facets (Smart Views, Year/Month tree, searchable Channels, Categories), bulk
// recategorization, exports, and keyboard navigation.

import { overrideKey } from '../background/classifier.js';
import { formatDuration } from '../background/journal.js';
import {
  DEVICE_LABELS,
  KIND_LABELS,
  SMART_VIEWS,
  SOURCE_LABELS,
  buildSearchIndex,
  buildSearchParams,
  exportSearchResults,
  fold,
  formatClock,
  formatItalianDay,
  highlightParts,
  isYoutubeVideoKind,
  parseSearchParams,
  searchItems,
} from '../shared/search.js';
import { localDay } from '../shared/utils.js';
import { initPageTheme, themeButtonView } from '../shared/theme.js';
import { assignableCategories, buildColorMap, resolveCategoryColor } from './categories-model.js';

export const ROW_HEIGHT = 38;
const OVERSCAN = 20;
const NO_MEASURE_LIMIT = 100;
const CHANNELS_PAGE_SIZE = 40;

const DEVICE_OPTIONS = [
  ['all', 'Tutti i dispositivi'],
  ['pc', 'PC'],
  ['phone', 'Telefono'],
  ['unknown', 'Sconosciuto (passato)'],
];

const SOURCE_OPTIONS = [
  ['all', 'Tutte le fonti'],
  ['takeout', 'Google Takeout'],
  ['youtube', 'PC (live)'],
  ['yt_account', 'Cronologia YouTube'],
  ['chrome_sync', 'Sync telefono'],
  ['backfill', 'Cronologia Chrome'],
  ['tab', 'Schede PC'],
];

const SORT_OPTIONS = [
  ['relevance', 'Ordina: Rilevanza'],
  ['date', 'Ordina: Data'],
  ['title', 'Ordina: Titolo'],
  ['channel', 'Ordina: Canale'],
  ['category', 'Ordina: Categoria'],
  ['duration', 'Ordina: Durata'],
  ['views', 'Ordina: Volte visto'],
];

const GROUP_OPTIONS = [
  ['none', 'Nessun raggruppamento'],
  ['channel', 'Raggruppa per Canale'],
  ['year', 'Raggruppa per Anno'],
  ['month', 'Raggruppa per Mese'],
  ['day', 'Raggruppa per Giorno'],
  ['category', 'Raggruppa per Categoria'],
  ['device', 'Raggruppa per Dispositivo'],
  ['source', 'Raggruppa per Fonte'],
];

const EXPORT_OPTIONS = [
  ['csv', 'CSV'],
  ['json', 'JSON'],
  ['markdown', 'Markdown'],
  ['llm', 'Testo per LLM'],
];

const SYNTAX_EXAMPLES = [
  ['volte:>=2', 'Video rivisti più volte'],
  ['-tipo:short -tipo:music', 'Solo video normali'],
  ['dal:2024 al:2024', 'Guardati nel 2024'],
  ['ore:22-2', 'Guardati di notte (22–02)'],
  ['durata:>=15m', 'Almeno 15 minuti'],
  ['is:senzacanale', 'Senza canale'],
  ['storia | scienza', 'Storia OPPURE Scienza'],
];

const NAV_VIEWS = [
  ['dashboard.html#oggi', 'Oggi'],
  ['dashboard.html#settimana', 'Settimana / Mese'],
  ['dashboard.html#recap', 'Recap'],
  ['dashboard.html#esplora', 'Esplora'],
  ['dashboard.html#categorie', 'Categorie'],
  ['dashboard.html#diario', 'Diario'],
  ['dashboard.html#impostazioni', 'Impostazioni'],
];

function isEditableTarget(target) {
  const tag = target?.tagName?.toUpperCase?.() ?? '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function queryNeedsAllSessions(rawQuery) {
  return /\b(?:tipo|type|kind|is):(?:pagina|page|web|ricerca|search|google|ricerca_yt|yt_search|nonclassificato|unclassified)\b|\b(?:sito|site|domain|host|ricerca|query):/i.test(
    String(rawQuery ?? ''),
  );
}

/**
 * Mount the Everything-style Video Archive & Search workspace inside `root`.
 *
 * `dataSource` supplies:
 * - `loadVideos()` -> `{ sessions, ytMeta, categories, totalSessionsCount }`
 * - `loadAll()` -> `{ sessions, ytMeta, categories, totalSessionsCount }`
 * - `applyOverrides(overrides)` -> persists category overrides in IndexedDB
 */
export function createSearchPage(
  document,
  root,
  {
    dataSource,
    openUrl,
    copyText,
    downloadText,
    syncUrl = () => {},
    confirm = () => true,
    initialSearch = '',
    now = () => Date.now(),
  },
) {
  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  function makeSelect(id, className, entries, initialValue, ariaLabel) {
    const select = make('select', className);
    if (id) select.id = id;
    if (ariaLabel) select.setAttribute('aria-label', ariaLabel);
    for (const [val, label] of entries) {
      const opt = make('option', '', label);
      opt.value = val;
      if (val === initialValue) opt.selected = true;
      select.append(opt);
    }
    select.value = initialValue;
    return select;
  }

  const initial = parseSearchParams(initialSearch);

  // State
  let allSessionsLoaded = false;
  let loadingAllPromise = null;
  let totalSessionsInDb = 0;
  let categoriesList = [];
  let colorMap = new Map();
  let indexed = buildSearchIndex([], { now: now() });
  let searchResult = searchItems([], '', { now: now() });
  let displayItems = [];

  let mode = initial.mode; // 'videos' | 'sessions'
  let smartView = initial.smartView;
  let scopeYear = initial.scopeYear;
  let scopeMonth = initial.scopeMonth;
  let scopeChannel = initial.scopeChannel;
  let scopeCategory = initial.scopeCategory;
  let deviceFilter = initial.deviceFilter;
  let sourceFilter = initial.sourceFilter;
  let onlyMeasured = initial.onlyMeasured;
  let onlyRewatched = initial.onlyRewatched;
  let sortBy = initial.sortBy;
  let sortDir = initial.sortDir;
  let groupBy = initial.groupBy;
  let matchCase = false;
  let wholeWord = false;
  let regexMode = false;
  let sidebarVisible = true;
  let channelFilterText = '';
  let channelsShownLimit = CHANNELS_PAGE_SIZE;

  const expandedYears = new Set();
  if (scopeYear) expandedYears.add(scopeYear);
  if (scopeMonth) expandedYears.add(scopeMonth.slice(0, 4));
  const collapsedGroups = new Set();
  const selectedIds = new Set();
  let lastCheckedIndex = -1;
  let activeRowIndex = -1;
  let toastTimer = null;

  // --- Build DOM ---

  const app = make('div', 'search-app');

  // Shared topbar
  const topbar = make('header', 'topbar');
  topbar.append(make('h1', '', 'Diario Attività'));
  const nav = make('nav', 'views-nav');
  nav.setAttribute('aria-label', 'Viste');
  for (const [href, label] of NAV_VIEWS) {
    const a = make('a', '', label);
    a.href = href;
    nav.append(a);
  }
  const activeNav = make('a', '', 'Archivio video');
  activeNav.href = 'search.html';
  activeNav.setAttribute('aria-current', 'page');
  nav.append(activeNav);

  const topbarTools = make('div', 'topbar-tools');
  const sidebarToggleBtn = make('button', 'tool-btn active', '☰ Filtri');
  sidebarToggleBtn.id = 'search-sidebar-toggle';
  sidebarToggleBtn.type = 'button';
  const syntaxToggleBtn = make('button', 'tool-btn', 'Sintassi (?)');
  syntaxToggleBtn.id = 'search-syntax-toggle';
  syntaxToggleBtn.type = 'button';
  const themeToggleBtn = make('button', 'tool-btn');
  themeToggleBtn.id = 'theme-toggle';
  themeToggleBtn.type = 'button';
  topbarTools.append(sidebarToggleBtn, syntaxToggleBtn, themeToggleBtn);
  topbar.append(nav, topbarTools);

  const themeController = initPageTheme({
    onChange({ mode: themeMode, prefersDark }) {
      const view = themeButtonView(themeMode, prefersDark);
      themeToggleBtn.textContent = view.text;
      themeToggleBtn.title = view.title;
      themeToggleBtn.setAttribute('aria-label', view.title);
    },
  });
  themeToggleBtn.addEventListener('click', () => themeController.toggle());

  // Command bar
  const commandBar = make('section', 'command-bar');
  commandBar.setAttribute('aria-label', 'Ricerca dettagliata');

  const syntaxSheet = make('div', 'syntax-sheet');
  syntaxSheet.id = 'search-syntax-sheet';
  syntaxSheet.hidden = true;
  const syntaxHelp = make('p', 'syntax-help');
  syntaxHelp.append(
    'Operatori stile Everything: spazio = AND · ',
    make('code', '', '|'),
    ' o ',
    make('code', '', 'OR'),
    ' = OR · ',
    make('code', '', '-'),
    ' o ',
    make('code', '', '!'),
    ' = escludi · ',
    make('code', '', '"frase esatta"'),
    ' · ',
    make('code', '', '*'),
    ' ',
    make('code', '', '?'),
    ' jolly · Campi: ',
    make('code', '', 'canale:'),
    ' ',
    make('code', '', 'titolo:'),
    ' ',
    make('code', '', 'cat:'),
    ' ',
    make('code', '', 'tipo:'),
    ' (video, short, music, ricerca, pagina, rivisto, sottofondo, stimata, misurata, nonclassificato, senzacanale) · ',
    make('code', '', 'dal:'),
    ' / ',
    make('code', '', 'al:'),
    ' / ',
    make('code', '', 'data:'),
    ' (2024, 2024-05, oggi, 7d, 30d) · ',
    make('code', '', 'ore:'),
    ' (22-2, >=20) · ',
    make('code', '', 'durata:'),
    ' (>10m, <60s) · ',
    make('code', '', 'volte:'),
    ' (>=2) · ',
    make('code', '', 'dispositivo:'),
    ' · ',
    make('code', '', 'fonte:'),
    ' · ',
    make('code', '', 'id:'),
    ' · ',
    make('code', '', 'sito:'),
    ' · ',
    make('code', '', 'regex:'),
  );
  const syntaxExamples = make('div', 'syntax-examples');
  for (const [exampleQuery, label] of SYNTAX_EXAMPLES) {
    const btn = make('button', 'syntax-example', `${exampleQuery} — ${label}`);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      queryInput.value = exampleQuery;
      clearQueryBtn.hidden = false;
      onQueryChanged();
      queryInput.focus?.();
    });
    syntaxExamples.append(btn);
  }
  syntaxSheet.append(syntaxHelp, syntaxExamples);

  const searchRow = make('div', 'search-row');
  const queryWrap = make('div', 'search-input-wrap');
  const queryInput = make('input', 'query-input');
  queryInput.id = 'search-q';
  queryInput.type = 'search';
  queryInput.value = initial.q;
  queryInput.autocomplete = 'off';
  queryInput.placeholder = 'Cerca tra tutti i video YouTube… (es. canale:nome -tipo:short dal:2024 | "frase esatta")';
  const clearQueryBtn = make('button', 'clear-query', '×');
  clearQueryBtn.id = 'search-clear-q';
  clearQueryBtn.type = 'button';
  clearQueryBtn.title = 'Pulisci ricerca';
  clearQueryBtn.hidden = initial.q === '';
  queryWrap.append(queryInput, clearQueryBtn);

  const modeSwitch = make('div', 'mode-switch');
  modeSwitch.setAttribute('role', 'group');
  modeSwitch.setAttribute('aria-label', 'Modalità elenco');
  const modeVideosBtn = make('button', 'mode-btn', 'Video unici');
  modeVideosBtn.id = 'search-mode-videos';
  modeVideosBtn.type = 'button';
  const modeSessionsBtn = make('button', 'mode-btn', 'Tutte le visualizzazioni');
  modeSessionsBtn.id = 'search-mode-sessions';
  modeSessionsBtn.type = 'button';
  modeSwitch.append(modeVideosBtn, modeSessionsBtn);

  const toggles = make('div', 'search-toggles');
  const caseBtn = make('button', 'toggle-btn', 'Aa');
  caseBtn.id = 'search-toggle-case';
  caseBtn.type = 'button';
  caseBtn.title = 'Distingui maiuscole/minuscole';
  const wordBtn = make('button', 'toggle-btn', '\\b');
  wordBtn.id = 'search-toggle-word';
  wordBtn.type = 'button';
  wordBtn.title = 'Solo parola intera';
  const regexBtn = make('button', 'toggle-btn', '.*');
  regexBtn.id = 'search-toggle-regex';
  regexBtn.type = 'button';
  regexBtn.title = 'Espressione regolare';
  toggles.append(caseBtn, wordBtn, regexBtn);

  searchRow.append(queryWrap, modeSwitch, toggles);

  const filterBar = make('div', 'filter-bar');
  const deviceSelect = makeSelect('search-device', 'filter-device', DEVICE_OPTIONS, deviceFilter, 'Dispositivo');
  const sourceSelect = makeSelect('search-source', 'filter-source', SOURCE_OPTIONS, sourceFilter, 'Fonte');
  const sortSelect = makeSelect('search-sort', 'sort-by', SORT_OPTIONS, sortBy, 'Ordina per');
  const sortDirBtn = make('button', 'sort-dir', sortDir === 'asc' ? '▲' : '▼');
  sortDirBtn.id = 'search-sort-dir';
  sortDirBtn.type = 'button';
  sortDirBtn.title = 'Inverti ordinamento';
  const groupSelect = makeSelect('search-group', 'group-by', GROUP_OPTIONS, groupBy, 'Raggruppa per');

  const measuredLabel = make('label', 'chk-label');
  const measuredChk = make('input');
  measuredChk.id = 'search-only-measured';
  measuredChk.type = 'checkbox';
  measuredChk.checked = onlyMeasured;
  measuredLabel.append(measuredChk, ' Solo misurati');

  const rewatchedLabel = make('label', 'chk-label');
  const rewatchedChk = make('input');
  rewatchedChk.id = 'search-only-rewatched';
  rewatchedChk.type = 'checkbox';
  rewatchedChk.checked = onlyRewatched;
  rewatchedLabel.append(rewatchedChk, ' Solo rivisti (≥2)');

  const exportWrap = make('div', 'export-wrap');
  const exportFormatSelect = makeSelect('search-export-format', 'export-format', EXPORT_OPTIONS, 'csv', 'Formato esportazione');
  const exportBtn = make('button', 'export-btn', 'Esporta');
  exportBtn.id = 'search-export-btn';
  exportBtn.type = 'button';
  exportWrap.append(exportFormatSelect, exportBtn);

  filterBar.append(deviceSelect, sourceSelect, sortSelect, sortDirBtn, groupSelect, measuredLabel, rewatchedLabel, exportWrap);

  // Bulk bar
  const bulkBar = make('div', 'bulk-bar');
  bulkBar.id = 'search-bulk-bar';
  bulkBar.hidden = true;
  const bulkCount = make('span', 'bulk-count', '0 selezionati');
  const bulkSelectAllBtn = make('button', '', 'Seleziona tutti i risultati');
  bulkSelectAllBtn.id = 'search-bulk-select-all';
  bulkSelectAllBtn.type = 'button';
  const bulkClearBtn = make('button', '', 'Deseleziona');
  bulkClearBtn.id = 'search-bulk-clear';
  bulkClearBtn.type = 'button';
  const bulkCategorySelect = make('select');
  bulkCategorySelect.id = 'search-bulk-category';
  bulkCategorySelect.setAttribute('aria-label', 'Nuova categoria');
  const bulkApplyUrlBtn = make('button', 'bulk-primary', 'Categoria ai video');
  bulkApplyUrlBtn.id = 'search-bulk-apply-url';
  bulkApplyUrlBtn.type = 'button';
  const bulkApplyChannelBtn = make('button', '', 'Categoria ai canali');
  bulkApplyChannelBtn.id = 'search-bulk-apply-channel';
  bulkApplyChannelBtn.type = 'button';
  const bulkOpenBtn = make('button', '', 'Apri selezionati');
  bulkOpenBtn.id = 'search-bulk-open';
  bulkOpenBtn.type = 'button';
  const bulkCopyUrlsBtn = make('button', '', 'Copia URL');
  bulkCopyUrlsBtn.id = 'search-bulk-copy-urls';
  bulkCopyUrlsBtn.type = 'button';
  const bulkCopyMdBtn = make('button', '', 'Copia Markdown');
  bulkCopyMdBtn.id = 'search-bulk-copy-md';
  bulkCopyMdBtn.type = 'button';
  bulkBar.append(
    bulkCount,
    bulkSelectAllBtn,
    bulkClearBtn,
    make('span', 'bulk-sep'),
    bulkCategorySelect,
    bulkApplyUrlBtn,
    bulkApplyChannelBtn,
    make('span', 'bulk-sep'),
    bulkOpenBtn,
    bulkCopyUrlsBtn,
    bulkCopyMdBtn,
  );

  commandBar.append(syntaxSheet, searchRow, filterBar, bulkBar);

  // Workspace
  const workspace = make('div', 'workspace');
  const sidebar = make('aside', 'sidebar');
  sidebar.id = 'search-sidebar';

  // Sidebar: Smart Views
  const smartSection = make('section');
  smartSection.append(make('h2', '', 'Viste rapide'));
  const smartList = make('div', 'smart-list');
  const smartButtons = new Map();
  for (const view of SMART_VIEWS) {
    const btn = make('button', 'facet-btn');
    btn.type = 'button';
    btn.dataset.smartView = view.id;
    const lbl = make('span', 'facet-label', view.label);
    const cnt = make('span', 'facet-count', '0');
    btn.append(lbl, cnt);
    smartButtons.set(view.id, { btn, cnt });
    smartList.append(btn);
  }
  smartSection.append(smartList);

  // Sidebar: Years / Months
  const yearSection = make('section');
  yearSection.append(make('h2', '', 'Anni e mesi'));
  const yearTreeEl = make('div', 'year-tree');
  yearTreeEl.id = 'search-year-tree';
  yearSection.append(yearTreeEl);

  // Sidebar: Searchable Channels
  const channelSection = make('section');
  const channelHdr = make('div', 'sidebar-hdr');
  channelHdr.append(make('h2', '', 'Canali YouTube'));
  const channelTotalSpan = make('span', 'sidebar-count', '0');
  channelTotalSpan.id = 'search-channels-total';
  channelHdr.append(channelTotalSpan);
  const channelFilterInput = make('input', 'sidebar-filter');
  channelFilterInput.id = 'search-channel-filter';
  channelFilterInput.type = 'search';
  channelFilterInput.placeholder = 'Filtra tra tutti i canali…';
  const channelListEl = make('div', 'channel-list');
  channelListEl.id = 'search-channel-list';
  channelSection.append(channelHdr, channelFilterInput, channelListEl);

  // Sidebar: Categories
  const categorySection = make('section');
  categorySection.append(make('h2', '', 'Categorie'));
  const categoryListEl = make('div', 'category-list');
  categoryListEl.id = 'search-category-list';
  categorySection.append(categoryListEl);

  sidebar.append(smartSection, yearSection, channelSection, categorySection);

  // Main Results Pane
  const resultsPane = make('main', 'results-pane');
  const scopeBar = make('div', 'scope-bar');
  scopeBar.id = 'search-scope-bar';
  scopeBar.hidden = true;
  const scopeChips = make('div', 'scope-chips');
  const resetFiltersBtn = make('button', 'reset-filters', 'Azzera filtri');
  resetFiltersBtn.id = 'search-reset-filters';
  resetFiltersBtn.type = 'button';
  scopeBar.append(scopeChips, resetFiltersBtn);

  const errorBanner = make('p', 'error-banner');
  errorBanner.id = 'search-error';
  errorBanner.setAttribute('role', 'alert');
  errorBanner.hidden = true;

  const tableHeader = make('div', 'table-header');
  const selectAllChk = make('input');
  selectAllChk.id = 'search-select-all';
  selectAllChk.type = 'checkbox';
  selectAllChk.title = 'Seleziona / deseleziona tutti i risultati';

  const colSpecs = [
    ['title', 'Titolo', ''],
    ['channel', 'Canale', ''],
    ['category', 'Categoria', ''],
    ['views', 'Volte', 'col-num'],
    ['duration', 'Durata', 'col-num'],
    ['date', 'Ultima volta', ''],
  ];
  const colButtons = new Map();
  tableHeader.append(selectAllChk);
  for (const [key, label, extraClass] of colSpecs) {
    const btn = make('button', `col-hdr${extraClass ? ` ${extraClass}` : ''}`, label);
    btn.type = 'button';
    btn.dataset.sort = key;
    colButtons.set(key, { btn, baseLabel: label, extraClass });
    tableHeader.append(btn);
  }
  const actionsHdr = make('span', 'col-num', 'Azioni');
  tableHeader.append(actionsHdr);

  const viewport = make('div', 'viewport');
  viewport.id = 'search-viewport';
  const virtualContent = make('div', 'virtual-content');
  const spacerTop = make('div', 'spacer-top');
  const rowsContainer = make('div', 'rows-container');
  rowsContainer.id = 'search-rows';
  const spacerBottom = make('div', 'spacer-bottom');
  virtualContent.append(spacerTop, rowsContainer, spacerBottom);
  viewport.append(virtualContent);

  const emptyState = make('p', 'empty-results', 'Caricamento archivio…');
  emptyState.id = 'search-empty';

  resultsPane.append(scopeBar, errorBanner, tableHeader, viewport, emptyState);
  workspace.append(sidebar, resultsPane);

  // Bottom Status Bar
  const statusBar = make('footer', 'status-bar');
  const statusMetrics = make('span', 'status-metrics', 'Caricamento…');
  statusMetrics.id = 'search-status-metrics';
  const statusToast = make('span', 'status-toast');
  statusToast.id = 'search-status-toast';
  statusToast.setAttribute('role', 'status');
  statusBar.append(statusMetrics, statusToast);

  app.append(topbar, commandBar, workspace, statusBar);
  root.replaceChildren(app);

  // --- Helpers ---

  function showToast(message) {
    statusToast.textContent = message;
    clearTimeout(toastTimer);
    if (message) {
      toastTimer = setTimeout(() => {
        statusToast.textContent = '';
      }, 4500);
    }
  }

  function appendHighlighted(container, textValue, terms) {
    const parts = highlightParts(textValue, terms, matchCase);
    if (parts.length === 0) {
      container.textContent = textValue;
      return;
    }
    for (const part of parts) {
      if (part.hit) {
        const mark = document.createElement('mark');
        mark.textContent = part.text;
        container.append(mark);
      } else {
        container.append(document.createTextNode(part.text));
      }
    }
  }

  function currentEntries() {
    return mode === 'videos' ? indexed.videoEntries : indexed.sessionEntries;
  }

  function persistUrlState() {
    const qs = buildSearchParams({
      q: queryInput.value.trim(),
      mode,
      smartView,
      scopeYear,
      scopeMonth,
      scopeChannel,
      scopeCategory,
      deviceFilter,
      sourceFilter,
      onlyMeasured,
      onlyRewatched,
      sortBy,
      sortDir,
      groupBy,
    });
    syncUrl(qs);
  }

  function updateHeaderAndToggles() {
    modeVideosBtn.classList.toggle('active', mode === 'videos');
    modeVideosBtn.setAttribute('aria-pressed', String(mode === 'videos'));
    modeSessionsBtn.classList.toggle('active', mode === 'sessions');
    modeSessionsBtn.setAttribute('aria-pressed', String(mode === 'sessions'));

    caseBtn.classList.toggle('active', matchCase);
    wordBtn.classList.toggle('active', wholeWord);
    regexBtn.classList.toggle('active', regexMode);
    sortDirBtn.textContent = sortDir === 'asc' ? '▲' : '▼';

    // Update dynamic column headers between Video unici and Tutte le visualizzazioni
    colButtons.get('channel').baseLabel = mode === 'videos' ? 'Canale' : 'Canale / Sito';
    colButtons.get('views').baseLabel = mode === 'videos' ? 'Volte' : 'Dispositivo';
    colButtons.get('date').baseLabel = mode === 'videos' ? 'Ultima volta' : 'Data e ora';

    for (const [key, info] of colButtons) {
      const effectiveKey = key === 'views' && mode === 'sessions' ? 'device' : key;
      const active = sortBy === effectiveKey;
      info.btn.classList.toggle('active', active);
      info.btn.textContent = active ? `${info.baseLabel} ${sortDir === 'asc' ? '▲' : '▼'}` : info.baseLabel;
    }
  }

  function populateBulkCategories() {
    const assignable = assignableCategories(categoriesList);
    const prev = bulkCategorySelect.value;
    bulkCategorySelect.replaceChildren(
      ...assignable.map((cat) => {
        const opt = make('option', '', cat.name);
        opt.value = cat.name;
        return opt;
      }),
    );
    if (prev && assignable.some((c) => c.name === prev)) bulkCategorySelect.value = prev;
  }

  function renderSmartViews() {
    const counts = indexed.facets.smartCounts;
    for (const view of SMART_VIEWS) {
      const entry = smartButtons.get(view.id);
      if (!entry) continue;
      entry.btn.classList.toggle('active', smartView === view.id);
      if (!allSessionsLoaded && !view.videosOnly) {
        entry.cnt.textContent = view.id === 'all' ? String(totalSessionsInDb) : '…';
      } else {
        entry.cnt.textContent = String(counts[view.id] ?? 0);
      }
    }
  }

  function renderYearTree() {
    const years = mode === 'videos' ? indexed.facets.videos.years : indexed.facets.sessions.years;
    const nodes = [];
    for (const y of years) {
      const isExpanded = expandedYears.has(y.year);
      const isYearActive = scopeYear === y.year && !scopeMonth;
      const row = make('div', `year-row${isYearActive ? ' active' : ''}`);
      const caret = make('button', 'tree-caret', isExpanded ? '▾' : '▸');
      caret.type = 'button';
      caret.setAttribute('aria-label', `${isExpanded ? 'Comprimi' : 'Espandi'} ${y.year}`);
      caret.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (expandedYears.has(y.year)) expandedYears.delete(y.year);
        else expandedYears.add(y.year);
        renderYearTree();
      });

      const btn = make('button', 'year-label-btn');
      btn.type = 'button';
      btn.dataset.year = y.year;
      btn.append(make('span', 'facet-label', y.year), make('span', 'facet-count', String(y.count)));
      btn.addEventListener('click', () => {
        if (scopeYear === y.year && !scopeMonth) {
          scopeYear = null;
        } else {
          scopeYear = y.year;
          scopeMonth = null;
          expandedYears.add(y.year);
        }
        renderYearTree();
        runSearch();
      });
      row.append(caret, btn);
      nodes.push(row);

      if (isExpanded) {
        for (const m of y.months) {
          const mBtn = make('button', `facet-btn month-btn${scopeMonth === m.ym ? ' active' : ''}`);
          mBtn.type = 'button';
          mBtn.dataset.month = m.ym;
          mBtn.append(make('span', 'facet-label', m.label), make('span', 'facet-count', String(m.count)));
          mBtn.addEventListener('click', () => {
            if (scopeMonth === m.ym) {
              scopeMonth = null;
            } else {
              scopeMonth = m.ym;
              scopeYear = y.year;
            }
            renderYearTree();
            runSearch();
          });
          nodes.push(mBtn);
        }
      }
    }
    yearTreeEl.replaceChildren(...nodes);
  }

  function renderChannels() {
    const allChannels = indexed.facets.channels;
    channelTotalSpan.textContent = String(allChannels.length);
    const needle = fold(channelFilterText.trim());
    const filtered = needle ? allChannels.filter((c) => c.channelFold.includes(needle)) : allChannels;
    const limit = needle ? 100 : channelsShownLimit;
    const shown = filtered.slice(0, limit);

    const nodes = shown.map((c) => {
      const active = scopeChannel !== null && fold(scopeChannel) === c.channelFold;
      const btn = make('button', `facet-btn${active ? ' active' : ''}`);
      btn.type = 'button';
      btn.dataset.channel = c.channel;
      btn.title = `${c.channel} · ${c.videoCount} video (${c.watchCount} visualizzazioni · ${formatDuration(c.totalSec)})`;
      btn.append(make('span', 'facet-label', c.channel), make('span', 'facet-count', String(c.videoCount)));
      btn.addEventListener('click', () => {
        scopeChannel = active ? null : c.channel;
        renderChannels();
        runSearch();
      });
      return btn;
    });

    if (!needle && filtered.length > shown.length) {
      const moreBtn = make(
        'button',
        'sidebar-more',
        `Mostra altri canali (${filtered.length - shown.length} rimanenti)`,
      );
      moreBtn.type = 'button';
      moreBtn.addEventListener('click', () => {
        channelsShownLimit += 80;
        renderChannels();
      });
      nodes.push(moreBtn);
    }
    channelListEl.replaceChildren(...nodes);
  }

  function renderCategories() {
    const cats = mode === 'videos' ? indexed.facets.videos.categories : indexed.facets.sessions.categories;
    const nodes = cats.map(({ category, count }) => {
      const active = scopeCategory === category;
      const btn = make('button', `facet-btn${active ? ' active' : ''}`);
      btn.type = 'button';
      btn.dataset.category = category;
      const lbl = make('span', 'facet-label');
      const sw = make('span', 'swatch');
      sw.style.background = resolveCategoryColor(category, colorMap);
      lbl.append(sw, category);
      btn.append(lbl, make('span', 'facet-count', String(count)));
      btn.addEventListener('click', () => {
        scopeCategory = active ? null : category;
        renderCategories();
        runSearch();
      });
      return btn;
    });
    categoryListEl.replaceChildren(...nodes);
  }

  function renderScopeBar() {
    const chips = [];
    const addChip = (label, onRemove) => {
      const chip = make('button', 'scope-chip', `${label} ×`);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        onRemove();
        renderSidebar();
        runSearch();
      });
      chips.push(chip);
    };

    if (smartView !== 'yt_all') {
      const label = SMART_VIEWS.find((v) => v.id === smartView)?.label ?? smartView;
      addChip(`Vista: ${label}`, () => {
        smartView = 'yt_all';
        mode = 'videos';
      });
    }
    if (scopeMonth) {
      addChip(`Mese: ${scopeMonth}`, () => {
        scopeMonth = null;
      });
    } else if (scopeYear) {
      addChip(`Anno: ${scopeYear}`, () => {
        scopeYear = null;
      });
    }
    if (scopeChannel) {
      addChip(`Canale: ${scopeChannel}`, () => {
        scopeChannel = null;
      });
    }
    if (scopeCategory) {
      addChip(`Categoria: ${scopeCategory}`, () => {
        scopeCategory = null;
      });
    }
    if (deviceFilter !== 'all') {
      addChip(`Dispositivo: ${DEVICE_LABELS[deviceFilter] ?? deviceFilter}`, () => {
        deviceFilter = 'all';
        deviceSelect.value = 'all';
      });
    }
    if (sourceFilter !== 'all') {
      addChip(`Fonte: ${SOURCE_LABELS[sourceFilter] ?? sourceFilter}`, () => {
        sourceFilter = 'all';
        sourceSelect.value = 'all';
      });
    }
    if (onlyMeasured) {
      addChip('Solo misurati', () => {
        onlyMeasured = false;
        measuredChk.checked = false;
      });
    }
    if (onlyRewatched) {
      addChip('Solo rivisti (≥2)', () => {
        onlyRewatched = false;
        rewatchedChk.checked = false;
      });
    }
    if (queryInput.value.trim()) {
      addChip(`Query: ${queryInput.value.trim()}`, () => {
        queryInput.value = '';
        clearQueryBtn.hidden = true;
      });
    }

    scopeBar.hidden = chips.length === 0;
    scopeChips.replaceChildren(...chips);
  }

  function renderSidebar() {
    renderSmartViews();
    renderYearTree();
    renderChannels();
    renderCategories();
  }

  function buildDisplayItems() {
    const out = [];
    if (groupBy === 'none') {
      for (const item of searchResult.results) out.push({ kind: 'row', item });
      return out;
    }
    for (const group of searchResult.groups) {
      out.push({ kind: 'group', group });
      if (!collapsedGroups.has(group.key)) {
        for (const item of group.items) out.push({ kind: 'row', item });
      }
    }
    return out;
  }

  function updateBulkBar() {
    const count = selectedIds.size;
    bulkBar.hidden = count === 0;
    if (count > 0) {
      bulkCount.textContent = count === 1 ? '1 selezionato' : `${count} selezionati`;
      bulkSelectAllBtn.textContent = `Seleziona tutti i risultati (${searchResult.totalMatches})`;
      const selectedItems = searchResult.results.filter((item) => selectedIds.has(item.id));
      const hasChannel = selectedItems.some((item) => item.channel);
      bulkApplyChannelBtn.hidden = !hasChannel;
    }
    selectAllChk.checked =
      searchResult.results.length > 0 &&
      selectedIds.size >= searchResult.results.length &&
      searchResult.results.every((r) => selectedIds.has(r.id));
  }

  function updateStatusMetrics() {
    const ms = searchResult.elapsedMs < 1 ? searchResult.elapsedMs.toFixed(1) : Math.round(searchResult.elapsedMs);
    const dur = formatDuration(searchResult.totalDurationSec);
    const sel = selectedIds.size > 0 ? ` · ${selectedIds.size} selezionati` : '';
    statusMetrics.dataset.matches = String(searchResult.totalMatches);
    statusMetrics.dataset.watches = String(searchResult.totalWatches);
    if (mode === 'videos') {
      statusMetrics.textContent =
        `${searchResult.totalMatches.toLocaleString('it-IT')} video unici ` +
        `(${searchResult.totalWatches.toLocaleString('it-IT')} visualizzazioni) ` +
        `su ${indexed.videoEntries.length.toLocaleString('it-IT')} video indicizzati · ` +
        `Tempo: ${dur} · ${ms} ms${sel}`;
    } else {
      const indexedTotal = allSessionsLoaded ? indexed.sessionEntries.length : totalSessionsInDb;
      statusMetrics.textContent =
        `${searchResult.totalMatches.toLocaleString('it-IT')} risultati ` +
        `(${searchResult.uniqueVideoCount.toLocaleString('it-IT')} video unici) ` +
        `su ${indexedTotal.toLocaleString('it-IT')} sessioni · ` +
        `Tempo: ${dur} · ${ms} ms${sel}`;
    }
  }

  function jumpToVideoHistory(videoId) {
    mode = 'sessions';
    smartView = 'yt_all';
    scopeYear = null;
    scopeMonth = null;
    scopeChannel = null;
    scopeCategory = null;
    queryInput.value = `id:${videoId}`;
    clearQueryBtn.hidden = false;
    sortBy = 'date';
    sortDir = 'desc';
    sortSelect.value = 'date';
    renderSidebar();
    runSearch();
  }

  function renderVirtualRows() {
    const total = displayItems.length;
    emptyState.hidden = total > 0 || searchResult.error !== null;
    if (total === 0 && searchResult.error === null) {
      emptyState.textContent =
        indexed.videoEntries.length === 0 && indexed.sessionEntries.length === 0
          ? 'Nessun video o sessione presente nel database. Importa i dati da Google Takeout in Impostazioni.'
          : 'Nessun risultato corrisponde ai filtri attuali.';
    }
    viewport.hidden = total === 0;

    if (total === 0) {
      rowsContainer.replaceChildren();
      spacerTop.style.height = '0px';
      spacerBottom.style.height = '0px';
      updateBulkBar();
      updateStatusMetrics();
      return;
    }

    const height = viewport.clientHeight;
    let startIdx = 0;
    let endIdx = Math.min(total, NO_MEASURE_LIMIT);
    if (height > 0) {
      startIdx = Math.max(0, Math.floor(viewport.scrollTop / ROW_HEIGHT) - OVERSCAN);
      endIdx = Math.min(total, Math.ceil((viewport.scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
    }

    spacerTop.style.height = `${startIdx * ROW_HEIGHT}px`;
    spacerBottom.style.height = `${Math.max(0, total - endIdx) * ROW_HEIGHT}px`;

    const rendered = [];
    for (let i = startIdx; i < endIdx; i++) {
      const entry = displayItems[i];
      if (entry.kind === 'group') {
        const g = entry.group;
        const collapsed = collapsedGroups.has(g.key);
        const row = make('div', 'group-row');
        row.dataset.groupKey = g.key;
        const toggle = make('button', 'group-toggle');
        toggle.type = 'button';
        toggle.append(
          `${collapsed ? '▸' : '▾'} ${g.label}`,
          make(
            'span',
            'group-meta',
            `(${g.count} ${mode === 'videos' ? 'video' : g.count === 1 ? 'sessione' : 'sessioni'} · ${formatDuration(g.totalDurationSec)})`,
          ),
        );
        toggle.addEventListener('click', () => {
          if (collapsedGroups.has(g.key)) collapsedGroups.delete(g.key);
          else collapsedGroups.add(g.key);
          displayItems = buildDisplayItems();
          renderVirtualRows();
        });
        const selBtn = make('button', 'group-select', 'Seleziona gruppo');
        selBtn.type = 'button';
        selBtn.addEventListener('click', () => {
          for (const item of g.items) selectedIds.add(item.id);
          renderVirtualRows();
        });
        row.append(toggle, selBtn);
        rendered.push(row);
        continue;
      }

      const item = entry.item;
      const isSelected = selectedIds.has(item.id);
      const isActive = i === activeRowIndex;
      const row = make('div', `result-row${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}`);
      row.dataset.id = item.id;
      if (item.videoId) row.dataset.videoId = item.videoId;

      const chk = make('input', 'row-check');
      chk.type = 'checkbox';
      chk.checked = isSelected;
      chk.addEventListener('click', (ev) => {
        const want = chk.checked;
        if (ev?.shiftKey && lastCheckedIndex >= 0) {
          const lo = Math.min(lastCheckedIndex, i);
          const hi = Math.max(lastCheckedIndex, i);
          for (let k = lo; k <= hi; k++) {
            const d = displayItems[k];
            if (d?.kind === 'row') {
              if (want) selectedIds.add(d.item.id);
              else selectedIds.delete(d.item.id);
            }
          }
        } else if (want) {
          selectedIds.add(item.id);
        } else {
          selectedIds.delete(item.id);
        }
        lastCheckedIndex = i;
        renderVirtualRows();
      });

      // Title cell
      const titleCell = make('div', 'cell-title');
      const badge = make('span', `kind-badge kind-${item.kind}`, KIND_LABELS[item.kind] ?? item.kind);
      titleCell.append(badge);
      if (item.url) {
        const link = make('a', 'row-title-link');
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = item.title;
        appendHighlighted(link, item.title || item.url, searchResult.highlightTerms);
        titleCell.append(link);
      } else {
        const span = make('span', 'row-title-link');
        span.title = item.title;
        appendHighlighted(span, item.title || '(senza titolo)', searchResult.highlightTerms);
        titleCell.append(span);
      }
      if (item.background) titleCell.append(make('span', 'tag-pill', 'sottofondo'));
      if (item.estimated) titleCell.append(make('span', 'tag-pill', 'stima'));

      // Channel / Site cell
      const channelCell = make('div', 'cell-channel');
      if (item.channel) {
        const chBtn = make('button', 'row-channel-btn');
        chBtn.type = 'button';
        chBtn.title = `Filtra per canale: ${item.channel}`;
        appendHighlighted(chBtn, item.channel, searchResult.highlightTerms);
        chBtn.addEventListener('click', () => {
          scopeChannel = scopeChannel && fold(scopeChannel) === item.channelFold ? null : item.channel;
          renderChannels();
          runSearch();
        });
        channelCell.append(chBtn);
      } else if (item.domain) {
        const siteSpan = make('span', 'cell-category-text', item.domain);
        siteSpan.title = item.domain;
        channelCell.append(siteSpan);
      }

      // Category cell
      const catCell = make('div', 'cell-category');
      const sw = make('span', 'swatch');
      sw.style.background = resolveCategoryColor(item.category, colorMap);
      const catSpan = make('span', 'cell-category-text', item.category);
      catSpan.title = item.category;
      catCell.append(sw, catSpan);

      // Views / Device cell
      const viewsCell = make('div', 'cell-views');
      if (mode === 'videos') {
        if (item.watchCount > 1) {
          const vBtn = make('button', 'views-btn', `×${item.watchCount}`);
          vBtn.type = 'button';
          vBtn.title = `Visto ${item.watchCount} volte — clicca per vedere tutte le date`;
          vBtn.addEventListener('click', () => jumpToVideoHistory(item.videoId));
          viewsCell.append(vBtn);
        } else {
          viewsCell.textContent = '1';
        }
      } else {
        const dev = DEVICE_LABELS[item.device] ?? 'Sconosciuto';
        const src = SOURCE_LABELS[item.source] ?? item.source;
        viewsCell.textContent = dev;
        viewsCell.title = `${dev} · ${src}`;
      }

      // Duration cell
      const durCell = make('div', 'cell-duration', item.durationSec > 0 ? formatDuration(item.durationSec) : '–');
      if (item.videoDurationSec) {
        durCell.title = `Durata video: ${formatDuration(item.videoDurationSec)}`;
      }

      // Date cell
      const dateCell = make('div', 'cell-date');
      if (mode === 'videos') {
        dateCell.textContent = formatItalianDay(item.day) || '–';
        if (item.watchCount > 1 && item.firstWatched > 0) {
          dateCell.title = `Prima volta: ${formatItalianDay(localDay(item.firstWatched))} · Ultima volta: ${formatItalianDay(item.day)}`;
        }
      } else {
        const dayText = formatItalianDay(item.day);
        const clockText = item.timePrecision !== 'day' && item.start > 0 ? ` ${formatClock(item.start)}` : '';
        dateCell.textContent = `${dayText}${clockText}` || '–';
      }

      // Row actions
      const actionsCell = make('div', 'cell-actions');
      if (mode === 'videos' && item.watchCount > 1) {
        const histBtn = make('button', 'row-action-btn', 'Storico');
        histBtn.type = 'button';
        histBtn.title = 'Mostra tutte le visualizzazioni di questo video';
        histBtn.addEventListener('click', () => jumpToVideoHistory(item.videoId));
        actionsCell.append(histBtn);
      }
      if (item.url) {
        const copyBtn = make('button', 'row-action-btn', 'Copia');
        copyBtn.type = 'button';
        copyBtn.title = 'Copia URL negli appunti';
        copyBtn.addEventListener('click', () => {
          Promise.resolve(copyText(item.url)).then(() => showToast('URL copiato negli appunti.'));
        });
        actionsCell.append(copyBtn);
      }

      row.append(chk, titleCell, channelCell, catCell, viewsCell, durCell, dateCell, actionsCell);
      rendered.push(row);
    }

    rowsContainer.replaceChildren(...rendered);
    updateBulkBar();
    updateStatusMetrics();
  }

  function runSearch({ resetScroll = true } = {}) {
    updateHeaderAndToggles();
    searchResult = searchItems(currentEntries(), queryInput.value, {
      matchCase,
      wholeWord,
      regex: regexMode,
      smartView,
      scopeYear,
      scopeMonth,
      scopeChannel,
      scopeCategory,
      deviceFilter,
      sourceFilter,
      onlyMeasured,
      onlyRewatched,
      sortBy,
      sortDir,
      groupBy,
      now: now(),
    });

    if (searchResult.error) {
      errorBanner.textContent = searchResult.error;
      errorBanner.hidden = false;
    } else {
      errorBanner.textContent = '';
      errorBanner.hidden = true;
    }

    const validIds = new Set(currentEntries().map((e) => e.id));
    for (const id of [...selectedIds]) {
      if (!validIds.has(id)) selectedIds.delete(id);
    }

    displayItems = buildDisplayItems();
    if (activeRowIndex >= displayItems.length) activeRowIndex = displayItems.length - 1;
    if (resetScroll) viewport.scrollTop = 0;

    renderScopeBar();
    renderVirtualRows();
    persistUrlState();
  }

  async function ensureAllSessionsLoaded() {
    if (allSessionsLoaded) return;
    if (loadingAllPromise) return loadingAllPromise;
    statusMetrics.textContent = 'Caricamento completo di tutte le sessioni…';
    loadingAllPromise = (async () => {
      const data = await dataSource.loadAll();
      allSessionsLoaded = true;
      applyLoadedData(data);
    })().finally(() => {
      loadingAllPromise = null;
    });
    return loadingAllPromise;
  }

  function applyLoadedData(data) {
    categoriesList = data.categories ?? [];
    colorMap = buildColorMap(categoriesList);
    totalSessionsInDb = data.totalSessionsCount ?? data.sessions?.length ?? 0;
    indexed = buildSearchIndex(data.sessions ?? [], { ytMeta: data.ytMeta ?? [], now: now() });
    populateBulkCategories();
    renderSidebar();
    runSearch({ resetScroll: false });
  }

  async function loadInitial() {
    const needAll =
      !SMART_VIEWS.find((v) => v.id === smartView)?.videosOnly || queryNeedsAllSessions(queryInput.value);
    try {
      if (needAll) {
        const data = await dataSource.loadAll();
        allSessionsLoaded = true;
        applyLoadedData(data);
      } else {
        const data = await dataSource.loadVideos();
        allSessionsLoaded = false;
        applyLoadedData(data);
      }
    } catch (error) {
      emptyState.textContent = `Impossibile leggere il database: ${error?.message ?? error}`;
      emptyState.hidden = false;
      statusMetrics.textContent = 'Errore lettura database';
    }
  }

  async function refresh() {
    try {
      const data = allSessionsLoaded ? await dataSource.loadAll() : await dataSource.loadVideos();
      applyLoadedData(data);
    } catch (error) {
      showToast(`Errore aggiornamento: ${error?.message ?? error}`);
    }
  }

  function onQueryChanged() {
    if (queryNeedsAllSessions(queryInput.value)) {
      if (SMART_VIEWS.find((v) => v.id === smartView)?.videosOnly) {
        smartView = 'all';
        mode = 'sessions';
        renderSidebar();
      }
      if (!allSessionsLoaded) {
        ensureAllSessionsLoaded();
        return;
      }
    }
    runSearch();
  }

  // --- Event Listeners ---

  let typingTimer = null;
  queryInput.addEventListener('input', () => {
    clearQueryBtn.hidden = queryInput.value === '';
    clearTimeout(typingTimer);
    // Immediate when dataset is small, tiny 60 ms debounce when > 5,000 items to keep typing silky smooth.
    if (currentEntries().length <= 5000) {
      onQueryChanged();
    } else {
      typingTimer = setTimeout(onQueryChanged, 60);
    }
  });

  clearQueryBtn.addEventListener('click', () => {
    queryInput.value = '';
    clearQueryBtn.hidden = true;
    runSearch();
    queryInput.focus?.();
  });

  modeVideosBtn.addEventListener('click', () => {
    if (mode === 'videos') return;
    mode = 'videos';
    if (!SMART_VIEWS.find((v) => v.id === smartView)?.videosOnly) {
      smartView = 'yt_all';
    }
    if (sortBy === 'device') {
      sortBy = 'relevance';
      sortSelect.value = 'relevance';
    }
    selectedIds.clear();
    collapsedGroups.clear();
    renderSidebar();
    runSearch();
  });

  modeSessionsBtn.addEventListener('click', () => {
    if (mode === 'sessions') return;
    mode = 'sessions';
    selectedIds.clear();
    collapsedGroups.clear();
    renderSidebar();
    runSearch();
  });

  caseBtn.addEventListener('click', () => {
    matchCase = !matchCase;
    runSearch();
  });
  wordBtn.addEventListener('click', () => {
    wholeWord = !wholeWord;
    runSearch();
  });
  regexBtn.addEventListener('click', () => {
    regexMode = !regexMode;
    runSearch();
  });

  deviceSelect.addEventListener('change', () => {
    deviceFilter = deviceSelect.value;
    runSearch();
  });
  sourceSelect.addEventListener('change', () => {
    sourceFilter = sourceSelect.value;
    runSearch();
  });
  sortSelect.addEventListener('change', () => {
    sortBy = sortSelect.value;
    sortDir = sortBy === 'title' || sortBy === 'channel' || sortBy === 'category' ? 'asc' : 'desc';
    runSearch();
  });
  sortDirBtn.addEventListener('click', () => {
    sortDir = sortDir === 'desc' ? 'asc' : 'desc';
    runSearch();
  });
  groupSelect.addEventListener('change', () => {
    groupBy = groupSelect.value;
    collapsedGroups.clear();
    runSearch();
  });

  measuredChk.addEventListener('change', () => {
    onlyMeasured = measuredChk.checked;
    runSearch();
  });
  rewatchedChk.addEventListener('change', () => {
    onlyRewatched = rewatchedChk.checked;
    runSearch();
  });

  for (const [key, { btn }] of colButtons) {
    btn.addEventListener('click', () => {
      const targetSort = key === 'views' && mode === 'sessions' ? 'device' : key;
      if (sortBy === targetSort) {
        sortDir = sortDir === 'desc' ? 'asc' : 'desc';
      } else {
        sortBy = targetSort;
        sortDir = targetSort === 'title' || targetSort === 'channel' || targetSort === 'category' ? 'asc' : 'desc';
      }
      if ([...sortSelect.options].some((o) => o.value === sortBy)) sortSelect.value = sortBy;
      runSearch();
    });
  }

  for (const view of SMART_VIEWS) {
    const entry = smartButtons.get(view.id);
    entry.btn.addEventListener('click', async () => {
      smartView = view.id;
      if (view.videosOnly) {
        // Keep user's current mode (videos or sessions) when moving among video views
      } else {
        mode = 'sessions';
        if (!allSessionsLoaded) await ensureAllSessionsLoaded();
      }
      selectedIds.clear();
      renderSidebar();
      runSearch();
    });
  }

  channelFilterInput.addEventListener('input', () => {
    channelFilterText = channelFilterInput.value;
    channelsShownLimit = CHANNELS_PAGE_SIZE;
    renderChannels();
  });

  sidebarToggleBtn.addEventListener('click', () => {
    sidebarVisible = !sidebarVisible;
    sidebar.hidden = !sidebarVisible;
    sidebarToggleBtn.classList.toggle('active', sidebarVisible);
  });

  syntaxToggleBtn.addEventListener('click', () => {
    syntaxSheet.hidden = !syntaxSheet.hidden;
    syntaxToggleBtn.classList.toggle('active', !syntaxSheet.hidden);
  });

  resetFiltersBtn.addEventListener('click', () => {
    queryInput.value = '';
    clearQueryBtn.hidden = true;
    smartView = 'yt_all';
    mode = 'videos';
    scopeYear = null;
    scopeMonth = null;
    scopeChannel = null;
    scopeCategory = null;
    deviceFilter = 'all';
    sourceFilter = 'all';
    onlyMeasured = false;
    onlyRewatched = false;
    deviceSelect.value = 'all';
    sourceSelect.value = 'all';
    measuredChk.checked = false;
    rewatchedChk.checked = false;
    selectedIds.clear();
    renderSidebar();
    runSearch();
  });

  // Bulk actions
  selectAllChk.addEventListener('click', () => {
    if (selectAllChk.checked) {
      for (const item of searchResult.results) selectedIds.add(item.id);
    } else {
      selectedIds.clear();
    }
    renderVirtualRows();
  });

  bulkSelectAllBtn.addEventListener('click', () => {
    for (const item of searchResult.results) selectedIds.add(item.id);
    renderVirtualRows();
  });

  bulkClearBtn.addEventListener('click', () => {
    selectedIds.clear();
    renderVirtualRows();
  });

  async function applyBulkCategory(targetKind) {
    const category = bulkCategorySelect.value;
    if (!category) return;
    const selected = searchResult.results.filter((item) => selectedIds.has(item.id));
    const keys = new Set();
    for (const item of selected) {
      if (targetKind === 'channel') {
        if (item.channel) keys.add(overrideKey('channel', item.channel));
      } else if (item.url) {
        keys.add(overrideKey('url', item.url));
      }
    }
    const overrides = [...keys].map((key) => ({ key, category }));
    if (overrides.length === 0) {
      showToast(targetKind === 'channel' ? 'Nessun canale nei video selezionati.' : 'Nessun URL da riclassificare.');
      return;
    }
    const what = targetKind === 'channel' ? `${overrides.length} canali` : `${overrides.length} elementi`;
    if (!confirm(`Assegnare la categoria "${category}" a ${what}?`)) return;
    await dataSource.applyOverrides(overrides);
    selectedIds.clear();
    showToast(`Categoria "${category}" assegnata a ${what}. Riclassificazione in corso…`);
    // Optimistically update in-memory items so UI reflects immediately while SW finishes DB update.
    const urlSet = new Set(targetKind === 'url' ? selected.map((s) => s.url) : []);
    const chSet = new Set(targetKind === 'channel' ? selected.map((s) => s.channelFold).filter(Boolean) : []);
    const patch = (list) => {
      for (const entry of list) {
        if ((targetKind === 'url' && urlSet.has(entry.url)) || (targetKind === 'channel' && chSet.has(entry.channelFold))) {
          entry.category = category;
          entry.categoryFold = fold(category);
        }
      }
    };
    patch(indexed.videoEntries);
    patch(indexed.sessionEntries);
    renderSidebar();
    runSearch({ resetScroll: false });
  }

  bulkApplyUrlBtn.addEventListener('click', () => applyBulkCategory('url'));
  bulkApplyChannelBtn.addEventListener('click', () => applyBulkCategory('channel'));

  bulkOpenBtn.addEventListener('click', () => {
    const urls = [...new Set(searchResult.results.filter((i) => selectedIds.has(i.id) && i.url).map((i) => i.url))];
    if (urls.length === 0) return;
    if (urls.length > 10 && !confirm(`Aprire ${urls.length} schede nel browser?`)) return;
    for (const url of urls) openUrl(url);
  });

  bulkCopyUrlsBtn.addEventListener('click', () => {
    const urls = [...new Set(searchResult.results.filter((i) => selectedIds.has(i.id) && i.url).map((i) => i.url))];
    if (urls.length === 0) return;
    Promise.resolve(copyText(urls.join('\n'))).then(() => showToast(`Copiati ${urls.length} URL negli appunti.`));
  });

  bulkCopyMdBtn.addEventListener('click', () => {
    const items = searchResult.results.filter((i) => selectedIds.has(i.id));
    if (items.length === 0) return;
    const md = exportSearchResults(items, 'markdown', { query: queryInput.value, mode, now: now() });
    Promise.resolve(copyText(md)).then(() => showToast(`Copiati ${items.length} elementi in Markdown.`));
  });

  exportBtn.addEventListener('click', () => {
    const format = exportFormatSelect.value || 'csv';
    const content = exportSearchResults(searchResult.results, format, { query: queryInput.value, mode, now: now() });
    const ext = format === 'markdown' ? 'md' : format === 'llm' ? 'txt' : format;
    const mime =
      format === 'json'
        ? 'application/json'
        : format === 'markdown'
          ? 'text/markdown;charset=utf-8'
          : format === 'llm'
            ? 'text/plain;charset=utf-8'
            : 'text/csv;charset=utf-8';
    const day = localDay(now());
    downloadText(`diario-archivio-video-${day}.${ext}`, content, mime);
    showToast(`Esportati ${searchResult.results.length.toLocaleString('it-IT')} risultati in ${format.toUpperCase()}.`);
  });

  viewport.addEventListener('scroll', () => {
    renderVirtualRows();
  });

  function scrollActiveIntoView() {
    if (activeRowIndex < 0 || viewport.clientHeight <= 0) return;
    const rowTop = activeRowIndex * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    if (rowTop < viewport.scrollTop) viewport.scrollTop = rowTop;
    else if (rowBottom > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = rowBottom - viewport.clientHeight;
    }
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (selectedIds.size > 0) {
        event.preventDefault();
        selectedIds.clear();
        renderVirtualRows();
        return;
      }
      if (queryInput.value !== '') {
        event.preventDefault();
        queryInput.value = '';
        clearQueryBtn.hidden = true;
        runSearch();
      }
      return;
    }

    if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
      event.preventDefault();
      queryInput.focus?.();
      queryInput.select?.();
      return;
    }

    const editable = isEditableTarget(event.target);
    if (event.key === '/' && !editable) {
      event.preventDefault();
      queryInput.focus?.();
      return;
    }

    if (event.key === 'ArrowDown' && !editable && displayItems.length > 0) {
      event.preventDefault();
      let next = activeRowIndex + 1;
      while (next < displayItems.length && displayItems[next].kind !== 'row') next += 1;
      if (next < displayItems.length) {
        activeRowIndex = next;
        scrollActiveIntoView();
        renderVirtualRows();
      }
      return;
    }

    if (event.key === 'ArrowUp' && !editable && displayItems.length > 0) {
      event.preventDefault();
      let prev = activeRowIndex <= 0 ? 0 : activeRowIndex - 1;
      while (prev >= 0 && displayItems[prev].kind !== 'row') prev -= 1;
      if (prev >= 0) {
        activeRowIndex = prev;
        scrollActiveIntoView();
        renderVirtualRows();
      }
      return;
    }

    if (
      event.key === 'Enter' &&
      !editable &&
      event.target?.tagName?.toUpperCase?.() !== 'BUTTON' &&
      event.target?.tagName?.toUpperCase?.() !== 'A' &&
      activeRowIndex >= 0 &&
      displayItems[activeRowIndex]?.kind === 'row'
    ) {
      const item = displayItems[activeRowIndex].item;
      if (item.url) {
        event.preventDefault();
        openUrl(item.url);
      }
    }
  });

  queryInput.focus?.();
  const ready = loadInitial();

  return {
    ready,
    refresh,
    runSearch,
    isAllLoaded: () => allSessionsLoaded,
  };
}
