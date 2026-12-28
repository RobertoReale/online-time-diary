// Shared light/dark/system theme logic (pure helpers + browser persistence helpers).
// Pure functions (normalizeTheme, effectiveTheme, toggledTheme, themeButtonView) never touch
// DOM or storage, so node --test can test them directly.

export const THEME_STORAGE_KEY = 'diario.theme';

export const THEME_MODES = Object.freeze(['system', 'light', 'dark']);

export const THEME_OPTIONS = Object.freeze([
  { value: 'system', label: 'Automatico (segue il sistema)' },
  { value: 'light', label: 'Chiaro' },
  { value: 'dark', label: 'Scuro' },
]);

/** Coerce any stored value to a valid theme mode ('system' | 'light' | 'dark'). */
export function normalizeTheme(raw) {
  return THEME_MODES.includes(raw) ? raw : 'system';
}

/** The actual rendered scheme ('light' | 'dark') given the user setting and OS preference. */
export function effectiveTheme(mode, systemPrefersDark) {
  const normalized = normalizeTheme(mode);
  if (normalized === 'light' || normalized === 'dark') return normalized;
  return systemPrefersDark ? 'dark' : 'light';
}

/** What a one-click toggle switches to: always the opposite of the currently visible scheme. */
export function toggledTheme(mode, systemPrefersDark) {
  return effectiveTheme(mode, systemPrefersDark) === 'dark' ? 'light' : 'dark';
}

/** Label and accessible tooltip of the topbar quick theme toggle button (in Italian). */
export function themeButtonView(mode, systemPrefersDark) {
  const isDark = effectiveTheme(mode, systemPrefersDark) === 'dark';
  return isDark
    ? { text: '☀ Chiaro', title: 'Passa al tema chiaro', effective: 'dark' }
    : { text: '☾ Scuro', title: 'Passa al tema scuro', effective: 'light' };
}

/** Read the saved theme mode from localStorage (defaults to 'system'). */
export function readStoredTheme(storage = globalThis.localStorage) {
  try {
    return normalizeTheme(storage?.getItem?.(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

/** Persist `mode` in localStorage (removing the key for 'system'). */
export function writeStoredTheme(mode, storage = globalThis.localStorage) {
  const normalized = normalizeTheme(mode);
  try {
    if (normalized === 'system') storage?.removeItem?.(THEME_STORAGE_KEY);
    else storage?.setItem?.(THEME_STORAGE_KEY, normalized);
  } catch {
    // Storage unavailable: apply for the current session only.
  }
  return normalized;
}

/** Apply `mode` to `document.documentElement` via `data-theme` (removed for 'system'). */
export function applyThemeToDocument(mode, doc = globalThis.document) {
  const normalized = normalizeTheme(mode);
  const root = doc?.documentElement;
  if (!root) return normalized;
  if (normalized === 'system') delete root.dataset.theme;
  else root.dataset.theme = normalized;
  return normalized;
}

/**
 * Wire theme initialization, cross-tab sync (`storage` event), and OS scheme changes
 * (`prefers-color-scheme`) on an extension page. Returns `{ getMode, setMode, toggle }`.
 */
export function initPageTheme({ onChange } = {}) {
  const mql = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  const prefersDark = () => Boolean(mql?.matches);

  let mode = readStoredTheme();
  applyThemeToDocument(mode);

  const notify = () => {
    onChange?.({ mode, effective: effectiveTheme(mode, prefersDark()), prefersDark: prefersDark() });
  };

  const setMode = (next) => {
    mode = writeStoredTheme(next);
    applyThemeToDocument(mode);
    notify();
    return mode;
  };

  const toggle = () => setMode(toggledTheme(mode, prefersDark()));

  globalThis.addEventListener?.('storage', (event) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    mode = readStoredTheme();
    applyThemeToDocument(mode);
    notify();
  });

  mql?.addEventListener?.('change', () => {
    if (mode === 'system') notify();
  });

  notify();
  return {
    getMode: () => mode,
    getEffective: () => effectiveTheme(mode, prefersDark()),
    setMode,
    toggle,
  };
}
