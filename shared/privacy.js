// The privacy settings (spec B7, "Lista nera" and "Lista 'solo dominio'"; B1, `file://`
// "configurabile"; "Come nasce una sessione", point 5) and the one filter every session
// goes through before it is written (PLAN.md invariant 12). Pure: no chrome.*, indexedDB
// or document, so node --test can check it (PLAN.md section 1). The service worker and the
// dashboard keep the settings in chrome.storage.local under PRIVACY_SETTINGS_KEY, not in
// the database: a blacklisted domain must not appear anywhere in it, settings included.

import { domainOf, normalizeUrl } from './utils.js';

/** The chrome.storage.local key of the settings. */
export const PRIVACY_SETTINGS_KEY = 'privacySettings';

/** Bounds of the minimum session length, in seconds. */
export const MIN_SESSION_SEC_LIMITS = Object.freeze({ min: 0, max: 600 });

/** The settings before the owner changes anything. */
export const DEFAULT_PRIVACY_SETTINGS = Object.freeze({
  blacklist: Object.freeze([]),
  domainOnly: Object.freeze([]),
  trackFile: false,
  minSessionSec: 3,
});

/**
 * One entry of a domain list as it is stored: the bare host name, lower case, without
 * scheme, `www.`, `*.`, port, path or surrounding dots. '' when nothing is left.
 * "https://www.Site-B.test/pagina" -> "site-b.test".
 */
export function normalizeDomainEntry(entry) {
  let text = String(entry ?? '').trim().toLowerCase();
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  text = text.replace(/[/?#].*$/, '');
  text = text.replace(/^[^@]*@/, '');
  text = text.replace(/:\d*$/, '');
  text = text.replace(/^\*\./, '').replace(/^\.+|\.+$/g, '');
  text = text.replace(/^www\./, '');
  return /^[a-z0-9.-]+$/.test(text) && !text.includes('..') ? text : '';
}

/** A list of domains from text (one per line, or separated by commas or spaces), deduplicated. */
export function parseDomainList(text) {
  const entries = Array.isArray(text) ? text : String(text ?? '').split(/[\s,;]+/);
  const domains = [];
  for (const entry of entries) {
    const domain = normalizeDomainEntry(entry);
    if (domain && !domains.includes(domain)) domains.push(domain);
  }
  return domains;
}

/**
 * Complete, valid settings from what is stored (anything, missing included): unknown
 * fields dropped, lists normalized, a missing or invalid value replaced by its default.
 */
export function normalizePrivacySettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const sec = Number(value.minSessionSec);
  const validSec =
    value.minSessionSec !== null &&
    value.minSessionSec !== '' &&
    Number.isFinite(sec) &&
    sec >= MIN_SESSION_SEC_LIMITS.min &&
    sec <= MIN_SESSION_SEC_LIMITS.max;
  return {
    blacklist: Array.isArray(value.blacklist) ? parseDomainList(value.blacklist) : [],
    domainOnly: Array.isArray(value.domainOnly) ? parseDomainList(value.domainOnly) : [],
    trackFile: value.trackFile === true,
    minSessionSec: validSec ? sec : DEFAULT_PRIVACY_SETTINGS.minSessionSec,
  };
}

/** True when `domain` is `entry` or one of its subdomains. */
export function domainMatches(domain, entry) {
  return domain === entry || domain.endsWith(`.${entry}`);
}

/**
 * Which list covers `url` under `settings`: 'blacklist', 'domainOnly' (the blacklist wins
 * when a domain is on both), or null when the page is recorded in full. Subdomains are
 * covered by their domain: "site-b.test" covers "www.site-b.test" and "a.site-b.test".
 */
export function privacyRule(url, settings = DEFAULT_PRIVACY_SETTINGS) {
  const domain = domainOf(url);
  if (!domain) return null;
  if ((settings.blacklist ?? []).some((entry) => domainMatches(domain, entry))) return 'blacklist';
  if ((settings.domainOnly ?? []).some((entry) => domainMatches(domain, entry))) return 'domainOnly';
  return null;
}

/**
 * The one filter every session goes through before it is written (PLAN.md invariant 12):
 * null for a blacklisted domain (subdomains included) and, while `file://` pages are not
 * tracked, for a `file://` page; for a "solo dominio" domain, a copy with only the domain
 * left: URL `https://<host>/`, no title, no search, no video fields (the video id and the
 * channel would tell what was read as well as the path). Any other session is returned
 * as it is. `settings` is the normalized settings (normalizePrivacySettings).
 */
export function applyPrivacy(session, settings = DEFAULT_PRIVACY_SETTINGS) {
  if (!session) return null;
  const url = typeof session.url === 'string' ? session.url : '';
  if (!settings.trackFile && url.toLowerCase().startsWith('file:')) return null;
  // A record whose url names no host is judged by its stored domain.
  const domain = typeof session.domain === 'string' ? session.domain : '';
  const rule = privacyRule(url, settings) ?? (domain ? privacyRule(`https://${domain}/`, settings) : null);
  if (rule === 'blacklist') return null;
  if (rule === 'domainOnly') {
    return {
      ...session,
      url: url ? normalizeUrl(url, { domainOnly: true }) : url,
      title: '',
      search: null,
      yt: null,
    };
  }
  return session;
}
