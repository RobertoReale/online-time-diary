// Pure model for the "Recap" view (yearly and all-time summaries, persistent channels
// across months, monthly breakdown, and compact/monthly LLM exports). Pure: no chrome.*,
// indexedDB or document, so `node --test` can verify every calculation and export format
// (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { DEFAULT_CATEGORY } from '../background/sessions.js';
import { computeDaySummary } from '../background/summary.js';
import { LLM_CONTEXT_LINES, formatDuration } from '../background/journal.js';
import { resolveCategoryColor } from './categories-model.js';

const MONTHS_IT = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
];

const MONTHS_SHORT_IT = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

const YEAR_PATTERN = /^\d{4}$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const YM_PATTERN = /^\d{4}-\d{2}$/;

/** Domains excluded from "top non-YouTube sites" (they are shown under YouTube or searches). */
const EXCLUDED_SITE_DOMAINS = new Set([
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'google.com',
  'google.it',
  'bing.com',
  'duckduckgo.com',
  'ecosia.org',
]);

/** How many items each ranking table shows by default. */
export const RECAP_TOP_LIMIT = 20;

function oneLine(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `DD/MM/YYYY` of a `YYYY-MM-DD` day, or '' when invalid. */
export function formatItalianDay(day) {
  if (!DAY_PATTERN.test(String(day ?? ''))) return '';
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}

/** `"novembre 2026"` for `"2026-11"`. */
export function formatMonthLabel(ym) {
  if (!YM_PATTERN.test(String(ym ?? ''))) return String(ym ?? '');
  const year = ym.slice(0, 4);
  const monthIdx = Number(ym.slice(5, 7)) - 1;
  if (monthIdx < 0 || monthIdx > 11) return ym;
  return `${MONTHS_IT[monthIdx]} ${year}`;
}

/** `"nov 2026"` for `"2026-11"`, or `"nov"` when `includeYear` is false. */
export function formatMonthShort(ym, includeYear = true) {
  if (!YM_PATTERN.test(String(ym ?? ''))) return String(ym ?? '');
  const year = ym.slice(0, 4);
  const monthIdx = Number(ym.slice(5, 7)) - 1;
  if (monthIdx < 0 || monthIdx > 11) return ym;
  return includeYear ? `${MONTHS_SHORT_IT[monthIdx]} ${year}` : MONTHS_SHORT_IT[monthIdx];
}

/**
 * Parses the `#recap?...` query string: `{ scope: 'all' | 'YYYY' }`.
 * Missing or invalid `anno` falls back to `'all'`.
 */
export function parseRecapQuery(query) {
  const params = new URLSearchParams(query ?? '');
  const year = params.get('anno');
  if (year && YEAR_PATTERN.test(year)) return { scope: year };
  return { scope: 'all' };
}

/** The query part after `#recap?` for `scope` (`'anno=2025'` or `''` for `'all'`). */
export function recapQuery(scope) {
  return scope && YEAR_PATTERN.test(String(scope)) ? `anno=${scope}` : '';
}

/**
 * Distinct valid 4-digit years found among `days` (`YYYY-MM-DD`), newest first.
 */
export function availableYears(days) {
  const years = new Set();
  for (const day of days ?? []) {
    if (typeof day === 'string' && DAY_PATTERN.test(day)) years.add(day.slice(0, 4));
  }
  return [...years].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

function addMap(map, key, delta) {
  if (!key || !Number.isFinite(delta) || delta === 0) return;
  map.set(key, (map.get(key) ?? 0) + delta);
}

function addObj(obj, key, delta) {
  if (!key || !Number.isFinite(delta) || delta === 0) return;
  obj[key] = (obj[key] ?? 0) + delta;
}

function isVideo(session) {
  return Boolean(session?.yt?.videoId);
}

function isSearch(session) {
  return !isVideo(session) && Boolean(session?.search?.query);
}

function sessionSec(session) {
  if (Number.isFinite(session?.yt?.watchedSec)) return Math.max(0, session.yt.watchedSec);
  if (Number.isFinite(session?.durationSec) && session.durationSec >= 0) return session.durationSec;
  if (Number.isFinite(session?.start) && Number.isFinite(session?.end) && session.end > session.start) {
    return (session.end - session.start) / 1000;
  }
  return 0;
}

function topCategoryOf(byCategory) {
  let best = null;
  let bestSec = -1;
  for (const [cat, sec] of Object.entries(byCategory ?? {})) {
    if (sec > bestSec || (sec === bestSec && (best === null || cat < best))) {
      best = cat;
      bestSec = sec;
    }
  }
  return best;
}

function pushSample(list, value, max) {
  if (!value || list.length >= max || list.includes(value)) return;
  list.push(value);
}

/**
 * Builds the complete Recap model from `sessions` for `scope` (`'all'` or `'YYYY'`).
 * When `includeEstimates` is false, sessions with `estimated === true` are excluded.
 * All daily totals (`totalSec`, `byCategory`, `byDevice`, `youtubeSec`) are computed
 * through `computeDaySummary`, so totals match "Oggi" and "Settimana / Mese".
 */
export function computeRecap(
  sessions,
  {
    scope = 'all',
    includeEstimates = true,
    topChannelsLimit = RECAP_TOP_LIMIT,
    topSitesLimit = RECAP_TOP_LIMIT,
    topSearchesLimit = 30,
  } = {},
) {
  const yearFilter = scope && YEAR_PATTERN.test(String(scope)) ? String(scope) : null;
  const filtered = [];
  for (const s of sessions ?? []) {
    if (!s || typeof s.day !== 'string' || !DAY_PATTERN.test(s.day)) continue;
    if (!includeEstimates && s.estimated === true) continue;
    if (yearFilter && !s.day.startsWith(`${yearFilter}-`)) continue;
    filtered.push(s);
  }

  // Group sessions by day so daily totals reuse computeDaySummary (overlap-safe).
  const byDay = new Map();
  for (const s of filtered) {
    if (!byDay.has(s.day)) byDay.set(s.day, []);
    byDay.get(s.day).push(s);
  }
  const days = [...byDay.keys()].sort();

  const totalByCategory = {};
  const totalByDevice = {};
  let totalSec = 0;
  let estimatedSec = 0;
  let youtubeSec = 0;
  let youtubeBackgroundSec = 0;
  let totalSearches = 0;

  const globalVideos = new Set();
  const globalShorts = new Set();
  const globalChannels = new Map(); // channel -> { watches, sec, months: Set, years: Set, samples: [] }
  const globalSites = new Map(); // domain -> { visits, sec, samples: [] }
  const globalSearches = new Map(); // normalizedKey -> { query, engine, count }

  const yearBuckets = new Map();
  const monthBuckets = new Map();

  function ensureYear(year) {
    if (!yearBuckets.has(year)) {
      yearBuckets.set(year, {
        year,
        days: new Set(),
        months: new Set(),
        totalSec: 0,
        youtubeSec: 0,
        videos: new Set(),
        shorts: new Set(),
        videoPlays: 0,
        searches: 0,
        byCategory: {},
        channels: new Map(), // channel -> { watches, sec }
      });
    }
    return yearBuckets.get(year);
  }

  function ensureMonth(ym) {
    if (!monthBuckets.has(ym)) {
      monthBuckets.set(ym, {
        ym,
        year: ym.slice(0, 4),
        label: formatMonthLabel(ym),
        days: new Set(),
        totalSec: 0,
        estimatedSec: 0,
        youtubeSec: 0,
        videos: new Set(),
        shorts: new Set(),
        videoPlays: 0,
        searches: 0,
        byCategory: {},
        channels: new Map(), // channel -> { watches, sec, samples: [] }
        sites: new Map(), // domain -> { visits, sec, samples: [] }
        searchMap: new Map(), // key -> { query, engine, count }
      });
    }
    return monthBuckets.get(ym);
  }

  for (const day of days) {
    const daySessions = byDay.get(day);
    const summary = computeDaySummary(day, daySessions);
    const exactSummary = includeEstimates ? computeDaySummary(day, daySessions.filter((s) => s.estimated !== true)) : summary;
    const dayEstimatedSec = Math.max(0, summary.totalSec - exactSummary.totalSec);

    const year = day.slice(0, 4);
    const ym = day.slice(0, 7);
    const yb = ensureYear(year);
    const mb = ensureMonth(ym);

    totalSec += summary.totalSec;
    estimatedSec += dayEstimatedSec;
    youtubeSec += summary.youtube?.watchedSec ?? 0;
    youtubeBackgroundSec += summary.youtube?.backgroundSec ?? 0;
    for (const [cat, sec] of Object.entries(summary.byCategory ?? {})) {
      addObj(totalByCategory, cat, sec);
      addObj(yb.byCategory, cat, sec);
      addObj(mb.byCategory, cat, sec);
    }
    for (const [dev, sec] of Object.entries(summary.byDevice ?? {})) {
      addObj(totalByDevice, dev, sec);
    }

    yb.days.add(day);
    yb.months.add(ym);
    yb.totalSec += summary.totalSec;
    yb.youtubeSec += summary.youtube?.watchedSec ?? 0;

    mb.days.add(day);
    mb.totalSec += summary.totalSec;
    mb.estimatedSec += dayEstimatedSec;
    mb.youtubeSec += summary.youtube?.watchedSec ?? 0;

    for (const s of daySessions) {
      const sec = sessionSec(s);
      if (isVideo(s)) {
        const videoId = s.yt.videoId;
        const isShort = Boolean(s.yt.isShort);
        const title = oneLine(s.title);
        const channel = oneLine(s.yt.channel);

        if (isShort) {
          globalShorts.add(videoId);
          yb.shorts.add(videoId);
          mb.shorts.add(videoId);
        } else {
          globalVideos.add(videoId);
          yb.videos.add(videoId);
          mb.videos.add(videoId);
        }
        yb.videoPlays += 1;
        mb.videoPlays += 1;

        if (channel) {
          if (!globalChannels.has(channel)) {
            globalChannels.set(channel, { channel, videos: 0, sec: 0, months: new Set(), years: new Set(), sampleTitles: [] });
          }
          const gc = globalChannels.get(channel);
          gc.videos += 1;
          gc.sec += sec;
          gc.months.add(ym);
          gc.years.add(year);
          pushSample(gc.sampleTitles, title, 5);

          if (!yb.channels.has(channel)) yb.channels.set(channel, { channel, videos: 0, sec: 0 });
          const yc = yb.channels.get(channel);
          yc.videos += 1;
          yc.sec += sec;

          if (!mb.channels.has(channel)) mb.channels.set(channel, { channel, videos: 0, sec: 0, sampleTitles: [] });
          const mc = mb.channels.get(channel);
          mc.videos += 1;
          mc.sec += sec;
          pushSample(mc.sampleTitles, title, 5);
        }
      } else if (isSearch(s)) {
        const query = oneLine(s.search.query);
        const engine = s.search.engine || 'search';
        if (query) {
          totalSearches += 1;
          yb.searches += 1;
          mb.searches += 1;
          const skey = `${engine}|${query.toLowerCase()}`;
          if (!globalSearches.has(skey)) globalSearches.set(skey, { query, engine, count: 0 });
          globalSearches.get(skey).count += 1;
          if (!mb.searchMap.has(skey)) mb.searchMap.set(skey, { query, engine, count: 0 });
          mb.searchMap.get(skey).count += 1;
        }
      } else if (s.domain) {
        const domain = s.domain.toLowerCase();
        if (!EXCLUDED_SITE_DOMAINS.has(domain)) {
          const title = oneLine(s.title);
          if (!globalSites.has(domain)) globalSites.set(domain, { domain, visits: 0, sec: 0, sampleTitles: [] });
          const gs = globalSites.get(domain);
          gs.visits += 1;
          gs.sec += sec;
          pushSample(gs.sampleTitles, title, 4);

          if (!mb.sites.has(domain)) mb.sites.set(domain, { domain, visits: 0, sec: 0, sampleTitles: [] });
          const ms = mb.sites.get(domain);
          ms.visits += 1;
          ms.sec += sec;
          pushSample(ms.sampleTitles, title, 3);
        }
      }
    }
  }

  const allChannels = [...globalChannels.values()].map((c) => ({
    channel: c.channel,
    videos: c.videos,
    sec: Math.round(c.sec),
    activeMonths: c.months.size,
    activeYears: c.years.size,
    sampleTitles: c.sampleTitles,
  }));

  const persistentChannels = [...allChannels]
    .sort((a, b) => b.activeMonths - a.activeMonths || b.videos - a.videos || b.sec - a.sec || a.channel.localeCompare(b.channel, 'it'))
    .slice(0, topChannelsLimit);

  const topChannels = [...allChannels]
    .sort((a, b) => b.videos - a.videos || b.sec - a.sec || a.channel.localeCompare(b.channel, 'it'))
    .slice(0, topChannelsLimit);

  const topSites = [...globalSites.values()]
    .map((s) => ({ domain: s.domain, visits: s.visits, sec: Math.round(s.sec), sampleTitles: s.sampleTitles }))
    .sort((a, b) => b.sec - a.sec || b.visits - a.visits || a.domain.localeCompare(b.domain, 'it'))
    .slice(0, topSitesLimit);

  const topSearches = [...globalSearches.values()]
    .sort((a, b) => b.count - a.count || a.query.localeCompare(b.query, 'it'))
    .slice(0, topSearchesLimit);

  const years = [...yearBuckets.values()]
    .sort((a, b) => (a.year < b.year ? 1 : a.year > b.year ? -1 : 0))
    .map((yb) => {
      const topChannelEntry = [...yb.channels.values()].sort(
        (a, b) => b.videos - a.videos || b.sec - a.sec || a.channel.localeCompare(b.channel, 'it'),
      )[0];
      return {
        year: yb.year,
        activeMonths: yb.months.size,
        activeDays: yb.days.size,
        totalSec: yb.totalSec,
        youtubeSec: yb.youtubeSec,
        videos: yb.videos.size,
        shorts: yb.shorts.size,
        videoPlays: yb.videoPlays,
        uniqueChannels: yb.channels.size,
        searches: yb.searches,
        topCategory: topCategoryOf(yb.byCategory) || DEFAULT_CATEGORY,
        topChannel: topChannelEntry?.channel ?? '',
        byCategory: yb.byCategory,
      };
    });

  const months = [...monthBuckets.values()]
    .sort((a, b) => (a.ym < b.ym ? -1 : a.ym > b.ym ? 1 : 0))
    .map((mb) => {
      const channelsSorted = [...mb.channels.values()]
        .map((c) => ({ channel: c.channel, videos: c.videos, sec: Math.round(c.sec), sampleTitles: c.sampleTitles }))
        .sort((a, b) => b.videos - a.videos || b.sec - a.sec || a.channel.localeCompare(b.channel, 'it'));
      const sitesSorted = [...mb.sites.values()]
        .map((s) => ({ domain: s.domain, visits: s.visits, sec: Math.round(s.sec), sampleTitles: s.sampleTitles }))
        .sort((a, b) => b.sec - a.sec || b.visits - a.visits || a.domain.localeCompare(b.domain, 'it'));
      const searchesSorted = [...mb.searchMap.values()].sort(
        (a, b) => b.count - a.count || a.query.localeCompare(b.query, 'it'),
      );
      const topCategories = Object.entries(mb.byCategory)
        .filter(([, sec]) => sec > 0)
        .sort(([ka, a], [kb, b]) => b - a || ka.localeCompare(kb, 'it'))
        .map(([category, sec]) => ({ category, sec }));

      return {
        ym: mb.ym,
        year: mb.year,
        label: mb.label,
        activeDays: mb.days.size,
        totalSec: mb.totalSec,
        estimatedSec: mb.estimatedSec,
        youtubeSec: mb.youtubeSec,
        videos: mb.videos.size,
        shorts: mb.shorts.size,
        videoPlays: mb.videoPlays,
        uniqueChannels: mb.channels.size,
        searches: mb.searches,
        byCategory: mb.byCategory,
        topCategories: topCategories.slice(0, 5),
        topChannels: channelsSorted.slice(0, 40),
        topSites: sitesSorted.slice(0, 20),
        allSearches: searchesSorted,
      };
    });

  return {
    scope: yearFilter ?? 'all',
    includeEstimates,
    coverage: {
      oldestDay: days[0] ?? null,
      newestDay: days[days.length - 1] ?? null,
      activeDays: days.length,
      activeMonths: months.length,
      activeYears: years.length,
      totalSessions: filtered.length,
    },
    totals: {
      totalSec,
      estimatedSec,
      youtubeSec,
      youtubeBackgroundSec,
      youtubeVideos: globalVideos.size,
      youtubeShorts: globalShorts.size,
      uniqueChannels: allChannels.length,
      totalSearches,
      byCategory: totalByCategory,
      byDevice: totalByDevice,
    },
    years,
    months,
    persistentChannels,
    topChannels,
    topSites,
    topSearches,
  };
}

/**
 * Stacked bar chart data by month and category for Chart.js:
 * `{ labels: [...], datasets: [{ category, color, sec: [...] }] }`.
 */
export function monthlyCategoryStack(months, colorMap, { singleYear = false } = {}) {
  const totals = {};
  for (const m of months ?? []) {
    for (const [cat, sec] of Object.entries(m.byCategory ?? {})) addObj(totals, cat, sec);
  }
  const categories = Object.keys(totals)
    .filter((cat) => totals[cat] > 0)
    .sort((a, b) => totals[b] - totals[a] || a.localeCompare(b, 'it'));
  return {
    labels: (months ?? []).map((m) => formatMonthShort(m.ym, !singleYear)),
    datasets: categories.map((category) => ({
      category,
      color: resolveCategoryColor(category, colorMap),
      sec: (months ?? []).map((m) => m.byCategory?.[category] ?? 0),
    })),
  };
}

/** Human-readable coverage line in Italian, e.g. "Dati dal 05/03/2024 al 29/11/2026 · 890 giorni · 33 mesi · 3 anni". */
export function coverageText(coverage) {
  if (!coverage?.oldestDay) return 'Nessun dato disponibile per questo periodo.';
  const from = formatItalianDay(coverage.oldestDay);
  const to = formatItalianDay(coverage.newestDay);
  const days = coverage.activeDays === 1 ? '1 giorno' : `${coverage.activeDays} giorni`;
  const months = coverage.activeMonths === 1 ? '1 mese' : `${coverage.activeMonths} mesi`;
  const years = coverage.activeYears === 1 ? '1 anno' : `${coverage.activeYears} anni`;
  return `Dati dal ${from} al ${to} · ${days} attivi · ${months} · ${years}`;
}

/** Export filename for a recap artifact. */
export function recapFileName(scope, kind, extension) {
  const safeScope = scope && YEAR_PATTERN.test(String(scope)) ? String(scope) : 'tutti-gli-anni';
  if (kind === 'month') return `diario-recap-mese-${scope}.${extension}`;
  if (kind === 'pack') return `diario-recap-mesi-${safeScope}.${extension}`;
  return `diario-recap-${safeScope}.${extension}`;
}

// --- LLM Exports -----------------------------------------------------------------------

/**
 * Compact Markdown recap of the selected year (or all years), designed to fit in a single
 * LLM prompt even when the database holds tens of thousands of videos.
 */
export function buildRecapLlmText(recap) {
  const scopeLabel = recap.scope === 'all' ? 'Tutti gli anni' : `Anno ${recap.scope}`;
  const lines = [
    ...LLM_CONTEXT_LINES,
    '',
    `# Recap attività online — ${scopeLabel}`,
    coverageText(recap.coverage),
    `Tempo totale: ${formatDuration(recap.totals.totalSec)}` +
      (recap.totals.estimatedSec > 0 ? ` (di cui ~${formatDuration(recap.totals.estimatedSec)} stimati)` : ''),
    `YouTube: ${recap.totals.youtubeVideos} video unici, ${recap.totals.youtubeShorts} Shorts, ${recap.totals.uniqueChannels} canali unici, ${formatDuration(recap.totals.youtubeSec)} guardati`,
    `Ricerche registrate: ${recap.totals.totalSearches}`,
  ];

  const categories = Object.entries(recap.totals.byCategory)
    .filter(([, sec]) => sec > 0)
    .sort(([, a], [, b]) => b - a);
  if (categories.length > 0) {
    lines.push(
      `Per categoria: ${categories.map(([cat, sec]) => `${cat} ${formatDuration(sec)}`).join(' · ')}`,
    );
  }

  if (recap.years.length > 1) {
    lines.push('', '## Riepilogo per anno');
    for (const y of [...recap.years].reverse()) {
      const ch = y.topChannel ? ` · canale top: ${y.topChannel}` : '';
      lines.push(
        `- **${y.year}** (${y.activeMonths} mesi, ${y.activeDays} giorni): ${formatDuration(y.totalSec)} totali · ` +
          `${y.videos} video + ${y.shorts} Shorts (${y.uniqueChannels} canali) · ${y.searches} ricerche · categoria top: ${y.topCategory}${ch}`,
      );
    }
  }

  if (recap.persistentChannels.length > 0) {
    lines.push('', '## Canali YouTube più costanti nel tempo (per numero di mesi attivi)');
    for (const c of recap.persistentChannels.slice(0, 25)) {
      const samples = c.sampleTitles.length ? ` — es: ${c.sampleTitles.slice(0, 3).join(' | ')}` : '';
      lines.push(
        `- **${c.channel}**: ${c.activeMonths} ${c.activeMonths === 1 ? 'mese' : 'mesi'} · ${c.videos} video · ${formatDuration(c.sec)}${samples}`,
      );
    }
  }

  if (recap.topChannels.length > 0) {
    lines.push('', '## Canali YouTube con più video');
    for (const c of recap.topChannels.slice(0, 25)) {
      const samples = c.sampleTitles.length ? ` — es: ${c.sampleTitles.slice(0, 3).join(' | ')}` : '';
      lines.push(
        `- **${c.channel}**: ${c.videos} video (${c.activeMonths} ${c.activeMonths === 1 ? 'mese' : 'mesi'}) · ${formatDuration(c.sec)}${samples}`,
      );
    }
  }

  if (recap.topSites.length > 0) {
    lines.push('', '## Siti principali (esclusi YouTube e motori di ricerca)');
    for (const s of recap.topSites.slice(0, 20)) {
      const samples = s.sampleTitles.length ? ` — es: ${s.sampleTitles.slice(0, 2).join(' | ')}` : '';
      lines.push(`- **${s.domain}**: ${formatDuration(s.sec)} (${s.visits} visite)${samples}`);
    }
  }

  if (recap.topSearches.length > 0) {
    lines.push('', '## Ricerche più frequenti');
    lines.push(
      recap.topSearches
        .slice(0, 40)
        .map((s) => (s.count > 1 ? `"${s.query}" (×${s.count})` : `"${s.query}"`))
        .join(' · '),
    );
  }

  if (recap.months.length > 0) {
    lines.push('', '## Sintesi mese per mese');
    for (const m of recap.months) {
      const ch = m.topChannels
        .slice(0, 5)
        .map((c) => `${c.channel} (${c.videos})`)
        .join(', ');
      const searches = m.allSearches
        .slice(0, 6)
        .map((s) => `"${s.query}"`)
        .join(', ');
      const cats = m.topCategories
        .slice(0, 3)
        .map((c) => `${c.category} ${formatDuration(c.sec)}`)
        .join(', ');
      let line = `- **${m.label}** (${m.activeDays} gg, ${formatDuration(m.totalSec)}, ${m.videos + m.shorts} video, ${m.searches} ricerche)`;
      if (cats) line += ` · categorie: ${cats}`;
      if (ch) line += ` · canali: ${ch}`;
      if (searches) line += ` · ricerche: ${searches}`;
      lines.push(line);
    }
  }

  lines.push(
    '',
    '## Domanda suggerita per l\'LLM',
    'In base a questi dati, quali sono gli argomenti che mi catturano davvero nel tempo libero? Distingui tra interessi profondi e costanti negli anni, hobby o progetti pratici, curiosità esplorate a fasi e semplice svago leggero.',
  );

  return `${lines.join('\n')}\n`;
}

/**
 * Detailed Markdown dossier of a single month (`monthData` from `recap.months`), meant for
 * step-by-step monthly analysis before building a yearly recap.
 */
export function buildMonthLlmText(monthData) {
  const lines = [
    ...LLM_CONTEXT_LINES,
    '',
    `# Dossier mensile — ${monthData.label} (${monthData.ym})`,
    `Giorni attivi: ${monthData.activeDays} · Tempo totale: ${formatDuration(monthData.totalSec)}` +
      (monthData.estimatedSec > 0 ? ` (di cui ~${formatDuration(monthData.estimatedSec)} stimati)` : ''),
    `YouTube: ${monthData.videos} video unici, ${monthData.shorts} Shorts (${monthData.videoPlays} riproduzioni, ${monthData.uniqueChannels} canali), ${formatDuration(monthData.youtubeSec)} guardati`,
    `Ricerche: ${monthData.searches}`,
  ];

  if (monthData.topCategories.length > 0) {
    lines.push(
      `Categorie: ${monthData.topCategories.map((c) => `${c.category} ${formatDuration(c.sec)}`).join(' · ')}`,
    );
  }

  if (monthData.topChannels.length > 0) {
    lines.push('', '## Canali YouTube del mese (con titoli di esempio)');
    for (const c of monthData.topChannels) {
      const samples = c.sampleTitles.length ? `: ${c.sampleTitles.join(' | ')}` : '';
      lines.push(`- **${c.channel}** (${c.videos} video, ${formatDuration(c.sec)})${samples}`);
    }
  }

  if (monthData.allSearches.length > 0) {
    lines.push('', `## Ricerche del mese (${monthData.allSearches.length} distinte)`);
    lines.push(
      monthData.allSearches
        .slice(0, 200)
        .map((s) => (s.count > 1 ? `"${s.query}" (×${s.count})` : `"${s.query}"`))
        .join(' · '),
    );
  }

  if (monthData.topSites.length > 0) {
    lines.push('', '## Siti principali del mese (esclusi YouTube e motori di ricerca)');
    for (const s of monthData.topSites) {
      const samples = s.sampleTitles.length ? `: ${s.sampleTitles.join(' | ')}` : '';
      lines.push(`- **${s.domain}** (${formatDuration(s.sec)}, ${s.visits} visite)${samples}`);
    }
  }

  lines.push(
    '',
    '## Istruzione suggerita per l\'LLM',
    `Riassumi in 5–8 punti i temi e gli interessi reali che emergono nel mese di ${monthData.label}, separando gli argomenti di approfondimento/hobby dallo svago leggero.`,
  );

  return `${lines.join('\n')}\n`;
}

/**
 * Structured JSON bundle of monthly dossiers for hierarchical LLM analysis
 * (month → year → overall summary).
 */
export function buildMonthlyPackJson(recap, { now = Date.now() } = {}) {
  const payload = {
    format: 'diario-attivita-recap-mensile',
    formatVersion: 1,
    exportedAt: new Date(now).toISOString(),
    scope: recap.scope,
    includeEstimates: recap.includeEstimates,
    coverage: recap.coverage,
    suggestedWorkflow:
      'Analizza ciascun mese nell\'array "months" individuando i temi principali, poi raggruppa le sintesi per anno ("years") e infine produci un profilo complessivo distinguendo interessi duraturi, fasi temporanee e svago leggero.',
    totals: recap.totals,
    years: recap.years,
    persistentChannels: recap.persistentChannels,
    topChannels: recap.topChannels,
    topSites: recap.topSites,
    topSearches: recap.topSearches,
    months: recap.months.map((m) => ({
      ym: m.ym,
      year: m.year,
      label: m.label,
      activeDays: m.activeDays,
      totalSec: m.totalSec,
      youtubeSec: m.youtubeSec,
      videos: m.videos,
      shorts: m.shorts,
      uniqueChannels: m.uniqueChannels,
      searches: m.searches,
      topCategories: m.topCategories,
      topChannels: m.topChannels.slice(0, 30),
      topSites: m.topSites.slice(0, 15),
      searchesList: m.allSearches.slice(0, 150),
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}
