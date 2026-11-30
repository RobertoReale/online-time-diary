// Automatic session classifier (spec B4, "Organizzazione automatica"). Pure: no
// chrome.*, indexedDB, document or network (PLAN.md section 1).

import { domainOf, normalizeUrl } from '../shared/utils.js';

/** Assigned when no override and no rule match a session. */
export const DEFAULT_CATEGORY = 'non classificato';

const YOUTUBE_TIER_ORDER = ['ytChannel', 'keyword', 'urlPrefix', 'domain'];
const TYPE_SPECIFICITY = { urlPrefix: 3, domain: 2, keyword: 1, ytChannel: 4 };

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/^\.+/, '').replace(/^www\./, '');
}

function normalizeChannel(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function sessionDomainOf(session) {
  return normalizeDomain(session?.domain) || normalizeDomain(domainOf(session?.url ?? ''));
}

function isYouTubeSession(session, domain) {
  if (session?.yt) return true;
  if (session?.source === 'youtube' || session?.source === 'yt_account') return true;
  return domain === 'youtube.com' || domain.endsWith('.youtube.com') || domain === 'youtu.be';
}

/**
 * Canonical `overrides` table key for a manual correction of `type`
 * ('url' | 'domain' | 'channel') and `value`.
 */
export function overrideKey(type, value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (type === 'url') return `url:${normalizeUrl(text)}`;
  if (type === 'domain') return `domain:${normalizeDomain(text)}`;
  if (type === 'channel' || type === 'ytChannel') return `channel:${text}`;
  throw new TypeError(`unknown override type: ${type}`);
}

function categoryOf(entry) {
  if (typeof entry === 'string') return entry || null;
  if (entry && typeof entry.category === 'string' && entry.category) return entry.category;
  return null;
}

function addOverrideEntry(lookup, rawKey, rawEntry) {
  const category = categoryOf(rawEntry);
  if (!category) return;
  if (rawEntry && typeof rawEntry === 'object' && !rawKey && rawEntry.type && rawEntry.value) {
    addOverrideEntry(lookup, overrideKey(rawEntry.type, rawEntry.value), category);
    return;
  }
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) return;
  if (key.startsWith('url:')) {
    const rawUrl = key.slice(4).trim();
    if (!rawUrl) return;
    lookup.byUrl.set(rawUrl, category);
    lookup.byUrl.set(normalizeUrl(rawUrl), category);
  } else if (key.startsWith('domain:')) {
    const dom = normalizeDomain(key.slice(7));
    if (dom) lookup.byDomain.set(dom, category);
  } else if (key.startsWith('channel:')) {
    const ch = normalizeChannel(key.slice(8));
    if (ch) lookup.byChannel.set(ch, category);
  } else if (key.startsWith('ytChannel:')) {
    const ch = normalizeChannel(key.slice(10));
    if (ch) lookup.byChannel.set(ch, category);
  } else if (/^https?:\/\//i.test(key)) {
    lookup.byUrl.set(key, category);
    lookup.byUrl.set(normalizeUrl(key), category);
  }
}

/** Indexes `overrides` (table rows, Map, or plain object) by URL, domain and channel. */
function buildOverrideLookup(overrides) {
  const lookup = { byUrl: new Map(), byDomain: new Map(), byChannel: new Map() };
  if (!overrides) return lookup;
  if (Array.isArray(overrides)) {
    for (const row of overrides) addOverrideEntry(lookup, row?.key, row);
  } else if (overrides instanceof Map) {
    for (const [key, value] of overrides.entries()) addOverrideEntry(lookup, key, value);
  } else if (typeof overrides === 'object') {
    for (const [key, value] of Object.entries(overrides)) addOverrideEntry(lookup, key, value);
  }
  return lookup;
}

function matchOverride(session, domain, overrides) {
  const lookup = buildOverrideLookup(overrides);
  const url = typeof session?.url === 'string' ? session.url : '';
  if (url) {
    const byUrl = lookup.byUrl.get(normalizeUrl(url)) ?? lookup.byUrl.get(url);
    if (byUrl) return byUrl;
  }
  if (domain) {
    const byDomain = lookup.byDomain.get(domain);
    if (byDomain) return byDomain;
  }
  const channel = normalizeChannel(session?.yt?.channel);
  if (channel) {
    const byChannel = lookup.byChannel.get(channel);
    if (byChannel) return byChannel;
  }
  return null;
}

function matchDomain(sessionDomain, ruleValue) {
  const pattern = normalizeDomain(ruleValue);
  if (!sessionDomain || !pattern) return false;
  return sessionDomain === pattern || sessionDomain.endsWith(`.${pattern}`);
}

function matchUrlPrefix(sessionUrl, ruleValue) {
  if (!sessionUrl || typeof ruleValue !== 'string') return false;
  const prefix = ruleValue.trim();
  if (!prefix) return false;
  return sessionUrl.startsWith(prefix) || normalizeUrl(sessionUrl).startsWith(prefix);
}

function matchYtChannel(sessionChannel, sessionChannelUrl, ruleValue) {
  if (typeof ruleValue !== 'string') return false;
  const target = ruleValue.trim().toLowerCase();
  if (!target) return false;
  if (sessionChannel && sessionChannel === target) return true;
  if (sessionChannelUrl && (target.startsWith('/') || target.startsWith('http')) && sessionChannelUrl === target) {
    return true;
  }
  return false;
}

function matchKeyword(titleLower, ruleValue) {
  if (!titleLower || typeof ruleValue !== 'string') return false;
  const terms = ruleValue
    .split('|')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  return terms.some((term) => titleLower.includes(term));
}

function ruleMatches(rule, context) {
  if (!rule || !rule.category || !rule.type) return false;
  switch (rule.type) {
    case 'domain':
      return matchDomain(context.domain, rule.value);
    case 'urlPrefix':
      return matchUrlPrefix(context.url, rule.value);
    case 'ytChannel':
      return matchYtChannel(context.channel, context.channelUrl, rule.value);
    case 'keyword':
      return matchKeyword(context.titleLower, rule.value);
    default:
      return false;
  }
}

function rulePriority(rule) {
  const n = Number(rule?.priority);
  return Number.isFinite(n) ? n : 0;
}

function ruleSpecificity(rule) {
  if (rule.type === 'domain') return normalizeDomain(rule.value).length;
  if (rule.type === 'urlPrefix') return String(rule.value ?? '').trim().length;
  return 0;
}

/**
 * Picks the highest-priority rule among `matching`; on equal priority, prefers the more
 * specific type / longer pattern, then the earlier entry.
 */
function pickBestRule(matching) {
  let best = null;
  for (const rule of matching) {
    if (!best) {
      best = rule;
      continue;
    }
    const priDiff = rulePriority(rule) - rulePriority(best);
    if (priDiff > 0) {
      best = rule;
      continue;
    }
    if (priDiff < 0) continue;
    const typeDiff = (TYPE_SPECIFICITY[rule.type] ?? 0) - (TYPE_SPECIFICITY[best.type] ?? 0);
    if (typeDiff > 0) {
      best = rule;
      continue;
    }
    if (typeDiff === 0 && ruleSpecificity(rule) > ruleSpecificity(best)) {
      best = rule;
    }
  }
  return best;
}

function matchRule(session, domain, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  const context = {
    url: typeof session?.url === 'string' ? session.url : '',
    domain,
    titleLower: typeof session?.title === 'string' ? session.title.toLowerCase() : '',
    channel: normalizeChannel(session?.yt?.channel),
    channelUrl: normalizeChannel(session?.yt?.channelUrl),
  };
  const matching = rules.filter((rule) => ruleMatches(rule, context));
  if (matching.length === 0) return null;

  if (isYouTubeSession(session, domain)) {
    for (const type of YOUTUBE_TIER_ORDER) {
      const inTier = matching.filter((rule) => rule.type === type);
      if (inTier.length > 0) return pickBestRule(inTier);
    }
  }
  return pickBestRule(matching);
}

/**
 * Assigns `{ category, categorySource }` to `session` from `overrides` and `rules`
 * (spec B4). Order: override (URL, then domain, then channel) -> matching rule (highest
 * priority; on YouTube: ytChannel, then keyword on title, then urlPrefix, then domain) ->
 * 'non classificato' ('default').
 */
export function classify(session, rules = [], overrides = []) {
  if (!session || typeof session !== 'object') {
    return { category: DEFAULT_CATEGORY, categorySource: 'default' };
  }
  const domain = sessionDomainOf(session);

  const overrideCategory = matchOverride(session, domain, overrides);
  if (overrideCategory) {
    return { category: overrideCategory, categorySource: 'override' };
  }

  const matchedRule = matchRule(session, domain, rules);
  if (matchedRule) {
    return { category: matchedRule.category, categorySource: 'rule' };
  }

  return { category: DEFAULT_CATEGORY, categorySource: 'default' };
}
