// What the "Categorie" view shows (spec B4 "Coda 'da classificare'" and B5 row
// "Categorie"), plus category colour resolution across dashboard views. Pure: no chrome.*,
// indexedDB, document or network (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { CATEGORIES, OTHER_CATEGORY_COLOR, categoryColor } from '../shared/categories.js';
import { DEFAULT_CATEGORY, classify, overrideKey } from '../background/classifier.js';
import { domainOf, normalizeUrl } from '../shared/utils.js';

/** Key in `meta` storing user-defined categories and custom category colours. */
export const CATEGORIES_META_KEY = 'categories';

/** Rule types supported by `background/classifier.js`, in display order. */
export const RULE_TYPES = Object.freeze([
  Object.freeze({ value: 'domain', label: 'Dominio', placeholder: 'es. stackoverflow.com' }),
  Object.freeze({ value: 'urlPrefix', label: 'Prefisso URL', placeholder: 'es. https://www.youtube.com/feed/courses' }),
  Object.freeze({ value: 'ytChannel', label: 'Canale YouTube', placeholder: 'es. Nome canale' }),
  Object.freeze({ value: 'keyword', label: 'Parole chiave (titolo)', placeholder: 'es. lezione|tutorial|corso' }),
]);

const VALID_RULE_TYPES = new Set(RULE_TYPES.map((t) => t.value));
const RULE_TYPE_LABELS = new Map(RULE_TYPES.map((t) => [t.value, t.label]));
const DEFAULT_COLORS = new Map(CATEGORIES.map((c) => [c.name, c.color]));

const OVERRIDE_KIND_LABELS = Object.freeze({
  domain: 'Dominio',
  channel: 'Canale YouTube',
  url: 'URL',
});

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/^\.+/, '').replace(/^www\./, '');
}

function normalizeChannel(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim());
}

/**
 * Resolves the category list from `CATEGORIES` (defaults first, in spec order), custom
 * colours/entries saved in `meta.categories` (`storedCategories`), and any category names
 * referenced by `rules` or `overrides`.
 */
export function resolveCategories(storedCategories = [], rules = [], overrides = []) {
  const storedMap = new Map();
  if (Array.isArray(storedCategories)) {
    for (const item of storedCategories) {
      const name = typeof item?.name === 'string' ? item.name.trim() : '';
      if (!name) continue;
      storedMap.set(name, isHexColor(item.color) ? item.color.trim().toLowerCase() : null);
    }
  }

  const byName = new Map();
  for (const def of CATEGORIES) {
    const customColor = storedMap.get(def.name);
    byName.set(def.name, {
      name: def.name,
      color: customColor ?? def.color,
      isDefault: true,
      defaultColor: def.color,
    });
  }

  for (const [name, color] of storedMap) {
    if (byName.has(name)) continue;
    byName.set(name, {
      name,
      color: color ?? OTHER_CATEGORY_COLOR,
      isDefault: false,
      defaultColor: null,
    });
  }

  for (const entry of [...(rules ?? []), ...(overrides ?? [])]) {
    const name = typeof entry?.category === 'string' ? entry.category.trim() : '';
    if (!name || byName.has(name)) continue;
    byName.set(name, {
      name,
      color: DEFAULT_COLORS.get(name) ?? OTHER_CATEGORY_COLOR,
      isDefault: DEFAULT_COLORS.has(name),
      defaultColor: DEFAULT_COLORS.get(name) ?? null,
    });
  }

  return [...byName.values()];
}

/** Builds a `Map<categoryName, hexColor>` from resolved categories. */
export function buildColorMap(categories = []) {
  return new Map(categories.map((c) => [c.name, c.color]));
}

/** Returns the configured colour for `name`, falling back to `categoryColor(name)`. */
export function resolveCategoryColor(name, colorMap) {
  if (colorMap instanceof Map && colorMap.has(name)) return colorMap.get(name);
  if (colorMap && typeof colorMap === 'object' && Object.hasOwn(colorMap, name)) return colorMap[name];
  return categoryColor(name);
}

/** Categories that can be assigned by one-click queue actions and rules. */
export function assignableCategories(categories = []) {
  return categories.filter((c) => c.name !== DEFAULT_CATEGORY);
}

/** Validates a new category name and colour against `existingCategories`. */
export function validateNewCategory(rawName, rawColor, existingCategories = []) {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) return { ok: false, error: 'Inserisci il nome della categoria.' };
  const lower = name.toLowerCase();
  if (existingCategories.some((c) => c.name.toLowerCase() === lower)) {
    return { ok: false, error: `La categoria "${name}" esiste già.` };
  }
  const color = isHexColor(rawColor) ? rawColor.trim().toLowerCase() : OTHER_CATEGORY_COLOR;
  return { ok: true, category: { name, color } };
}

/** Serializes category definitions (`{ name, color }`) for storage in `db.meta`. */
export function serializeCategoriesMeta(categories = []) {
  return categories.map((c) => ({ name: c.name, color: c.color }));
}

function buildOverrideMatchers(overrides) {
  const urls = new Map();
  const domains = new Map();
  const channels = new Map();
  for (const row of overrides ?? []) {
    const category = typeof row?.category === 'string' ? row.category.trim() : '';
    const key = typeof row?.key === 'string' ? row.key.trim() : '';
    if (!category || !key) continue;
    if (key.startsWith('url:')) {
      const raw = key.slice(4).trim();
      if (raw) {
        urls.set(raw, category);
        urls.set(normalizeUrl(raw), category);
      }
    } else if (key.startsWith('domain:')) {
      const dom = normalizeDomain(key.slice(7));
      if (dom) domains.set(dom, category);
    } else if (key.startsWith('channel:')) {
      const ch = normalizeChannel(key.slice(8));
      if (ch) channels.set(ch, category);
    } else if (key.startsWith('ytChannel:')) {
      const ch = normalizeChannel(key.slice(10));
      if (ch) channels.set(ch, category);
    }
  }
  return { urls, domains, channels };
}

function hasAssignedOverride(session, domain, matchers) {
  const url = typeof session?.url === 'string' ? session.url : '';
  if (url) {
    const cat = matchers.urls.get(normalizeUrl(url)) ?? matchers.urls.get(url);
    if (cat && cat !== DEFAULT_CATEGORY) return true;
  }
  if (domain) {
    const cat = matchers.domains.get(domain);
    if (cat && cat !== DEFAULT_CATEGORY) return true;
  }
  const channel = normalizeChannel(session?.yt?.channel);
  if (channel) {
    const cat = matchers.channels.get(channel);
    if (cat && cat !== DEFAULT_CATEGORY) return true;
  }
  return false;
}

function sessionSeconds(session) {
  if (Number.isFinite(session?.start) && Number.isFinite(session?.end) && session.end > session.start) {
    return (session.end - session.start) / 1000;
  }
  if (Number.isFinite(session?.durationSec) && session.durationSec > 0) {
    return session.durationSec;
  }
  return 0;
}

/**
 * Computes the "da classificare" queue (spec B4): unclassified domains and YouTube
 * channels sorted by total time descending. Sessions already covered by an override
 * (e.g. just clicked while background reclassification is running) are excluded.
 * Returns `[{ kind: 'domain'|'channel', value, overrideKey, totalSec, sessionCount, sampleTitle }]`.
 */
export function unclassifiedQueue(sessions = [], overrides = []) {
  const matchers = buildOverrideMatchers(overrides);
  const groups = new Map();

  for (const s of sessions ?? []) {
    if (!s || typeof s !== 'object') continue;
    const category = s.category || DEFAULT_CATEGORY;
    if (category !== DEFAULT_CATEGORY) continue;
    const sec = sessionSeconds(s);
    if (sec <= 0) continue;

    const domain = normalizeDomain(s.domain) || normalizeDomain(domainOf(s.url ?? ''));
    if (hasAssignedOverride(s, domain, matchers)) continue;

    const rawChannel = typeof s.yt?.channel === 'string' ? s.yt.channel.trim() : '';
    let kind;
    let value;
    let groupKey;
    if (rawChannel) {
      kind = 'channel';
      value = rawChannel;
      groupKey = `channel:${rawChannel.toLowerCase()}`;
    } else if (domain) {
      kind = 'domain';
      value = domain;
      groupKey = `domain:${domain}`;
    } else {
      continue;
    }

    const existing = groups.get(groupKey);
    const start = Number.isFinite(s.start) ? s.start : 0;
    const title = typeof s.title === 'string' ? s.title.trim() : '';
    if (!existing) {
      groups.set(groupKey, {
        kind,
        value,
        overrideKey: overrideKey(kind, value),
        totalSec: sec,
        sessionCount: 1,
        lastStart: start,
        sampleTitle: title && title.toLowerCase() !== value.toLowerCase() ? title : '',
      });
    } else {
      existing.totalSec += sec;
      existing.sessionCount += 1;
      if (start >= existing.lastStart) {
        existing.lastStart = start;
        if (kind === 'channel') {
          existing.value = value;
          existing.overrideKey = overrideKey(kind, value);
        }
        if (title && title.toLowerCase() !== existing.value.toLowerCase()) {
          existing.sampleTitle = title;
        }
      }
    }
  }

  return [...groups.values()]
    .map(({ kind, value, overrideKey: key, totalSec, sessionCount, sampleTitle }) => ({
      kind,
      value,
      overrideKey: key,
      totalSec: Math.round(totalSec),
      sessionCount,
      sampleTitle,
    }))
    .sort(
      (a, b) =>
        b.totalSec - a.totalSec ||
        b.sessionCount - a.sessionCount ||
        (a.value < b.value ? -1 : a.value > b.value ? 1 : 0) ||
        (a.kind < b.kind ? -1 : 1),
    );
}

/**
 * The YouTube channels still to review: the channels whose videos took their category from
 * a general rule (YouTube's domain, a title keyword) and not from a choice about the
 * channel, so a channel of lessons counts as "intrattenimento" because it is on YouTube.
 * A channel leaves the list once it has a channel correction (`overrides`) or a matching
 * "Canale YouTube" rule (`rules`). Unclassified channels are in unclassifiedQueue instead.
 * Returns `{ items, total }`: `total` channels, the first `limit` of them in `items` as
 * `[{ kind: 'channel', value, overrideKey, totalSec, sessionCount, sampleTitle, category }]`,
 * longest first; `category` is the one most of the channel's time has now.
 */
export function channelReviewQueue(sessions = [], overrides = [], rules = [], limit = 50) {
  const matchers = buildOverrideMatchers(overrides);
  const channelRules = (rules ?? []).filter((rule) => rule?.type === 'ytChannel');
  const ruled = new Map();
  const groups = new Map();

  for (const s of sessions ?? []) {
    if (!s || typeof s !== 'object') continue;
    const rawChannel = typeof s.yt?.channel === 'string' ? s.yt.channel.trim() : '';
    if (!rawChannel) continue;
    const category = s.category || DEFAULT_CATEGORY;
    if (category === DEFAULT_CATEGORY || s.categorySource === 'override') continue;
    const sec = sessionSeconds(s);
    if (sec <= 0) continue;
    const domain = normalizeDomain(s.domain) || normalizeDomain(domainOf(s.url ?? ''));
    if (hasAssignedOverride(s, domain, matchers)) continue;

    const groupKey = rawChannel.toLowerCase();
    if (!ruled.has(groupKey)) {
      ruled.set(groupKey, channelRules.length > 0 && classify(s, channelRules, []).categorySource === 'rule');
    }
    if (ruled.get(groupKey)) continue;

    const start = Number.isFinite(s.start) ? s.start : 0;
    const title = typeof s.title === 'string' ? s.title.trim() : '';
    let group = groups.get(groupKey);
    if (!group) {
      group = { value: rawChannel, totalSec: 0, sessionCount: 0, lastStart: -Infinity, sampleTitle: '', byCategory: new Map() };
      groups.set(groupKey, group);
    }
    group.totalSec += sec;
    group.sessionCount += 1;
    group.byCategory.set(category, (group.byCategory.get(category) ?? 0) + sec);
    if (start >= group.lastStart) {
      group.lastStart = start;
      group.value = rawChannel;
      if (title) group.sampleTitle = title;
    }
  }

  const all = [...groups.values()]
    .map((group) => ({
      kind: 'channel',
      value: group.value,
      overrideKey: overrideKey('channel', group.value),
      totalSec: Math.round(group.totalSec),
      sessionCount: group.sessionCount,
      sampleTitle: group.sampleTitle,
      category: [...group.byCategory].sort(([ca, a], [cb, b]) => b - a || (ca < cb ? -1 : 1))[0][0],
    }))
    .sort(
      (a, b) =>
        b.totalSec - a.totalSec ||
        b.sessionCount - a.sessionCount ||
        (a.value < b.value ? -1 : a.value > b.value ? 1 : 0),
    );
  return { items: all.slice(0, limit), total: all.length };
}

/** Human-readable Italian label for a rule `type`. */
export function ruleTypeLabel(type) {
  return RULE_TYPE_LABELS.get(type) ?? String(type ?? '');
}

/** Sorts rules by priority descending, then category, type, value, and id. */
export function sortRules(rules = []) {
  return [...(rules ?? [])].sort((a, b) => {
    const priA = Number.isFinite(Number(a?.priority)) ? Number(a.priority) : 0;
    const priB = Number.isFinite(Number(b?.priority)) ? Number(b.priority) : 0;
    if (priB !== priA) return priB - priA;
    const catA = String(a?.category ?? '');
    const catB = String(b?.category ?? '');
    if (catA !== catB) return catA < catB ? -1 : 1;
    const typeA = String(a?.type ?? '');
    const typeB = String(b?.type ?? '');
    if (typeA !== typeB) return typeA < typeB ? -1 : 1;
    const valA = String(a?.value ?? '');
    const valB = String(b?.value ?? '');
    if (valA !== valB) return valA < valB ? -1 : 1;
    return (Number(a?.id) || 0) - (Number(b?.id) || 0);
  });
}

/** Filters rules by substring across value, category, type, and Italian type label. */
export function filterRules(rules = [], rawQuery = '') {
  const query = typeof rawQuery === 'string' ? rawQuery.trim().toLowerCase() : '';
  if (!query) return [...(rules ?? [])];
  return (rules ?? []).filter((rule) => {
    const haystacks = [rule?.value, rule?.category, rule?.type, ruleTypeLabel(rule?.type)];
    return haystacks.some((part) => typeof part === 'string' && part.toLowerCase().includes(query));
  });
}

/** Validates and normalizes rule input before writing to `db.rules`. */
export function validateRuleInput({ type, value, category, priority }) {
  if (!VALID_RULE_TYPES.has(type)) {
    return { ok: false, error: 'Tipo di regola non valido.' };
  }
  const trimmedValue = typeof value === 'string' ? value.trim() : '';
  if (!trimmedValue) {
    return { ok: false, error: 'Inserisci un valore per la regola.' };
  }
  const trimmedCategory = typeof category === 'string' ? category.trim() : '';
  if (!trimmedCategory) {
    return { ok: false, error: 'Scegli una categoria.' };
  }
  let parsedPriority = 10;
  if (priority !== '' && priority !== null && priority !== undefined) {
    const num = Number(priority);
    if (!Number.isFinite(num)) {
      return { ok: false, error: 'La priorità deve essere un numero.' };
    }
    parsedPriority = Math.round(num);
  }
  return {
    ok: true,
    rule: {
      type,
      value: trimmedValue,
      category: trimmedCategory,
      priority: parsedPriority,
    },
  };
}

/** Parses an `overrides` row (`{ key, category }`) for display in the UI. */
export function parseOverrideEntry(row) {
  const key = typeof row?.key === 'string' ? row.key : '';
  const category = typeof row?.category === 'string' ? row.category : DEFAULT_CATEGORY;
  if (key.startsWith('domain:')) {
    return { key, kind: 'domain', kindLabel: OVERRIDE_KIND_LABELS.domain, value: key.slice(7), category };
  }
  if (key.startsWith('channel:')) {
    return { key, kind: 'channel', kindLabel: OVERRIDE_KIND_LABELS.channel, value: key.slice(8), category };
  }
  if (key.startsWith('url:')) {
    return { key, kind: 'url', kindLabel: OVERRIDE_KIND_LABELS.url, value: key.slice(4), category };
  }
  return { key, kind: 'other', kindLabel: 'Altro', value: key, category };
}

/** Parses and sorts `overrides` rows by kind then target value. */
export function sortOverrides(overrides = []) {
  return (overrides ?? [])
    .filter((row) => row && typeof row.key === 'string' && row.key)
    .map(parseOverrideEntry)
    .sort((a, b) => (a.kind !== b.kind ? (a.kind < b.kind ? -1 : 1) : a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
}
