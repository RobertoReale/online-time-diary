import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  effectiveTheme,
  normalizeTheme,
  readStoredTheme,
  themeButtonView,
  toggledTheme,
  writeStoredTheme,
} from '../shared/theme.js';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('normalizeTheme accepts system, light, dark and falls back to system', () => {
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('dark'), 'dark');
  assert.equal(normalizeTheme('system'), 'system');
  assert.equal(normalizeTheme('blue'), 'system');
  assert.equal(normalizeTheme(null), 'system');
});

test('effectiveTheme and toggledTheme resolve system preference and flip visible scheme', () => {
  assert.equal(effectiveTheme('system', true), 'dark');
  assert.equal(effectiveTheme('system', false), 'light');
  assert.equal(effectiveTheme('light', true), 'light');
  assert.equal(effectiveTheme('dark', false), 'dark');

  // When OS is dark and setting is system, one click switches straight to light.
  assert.equal(toggledTheme('system', true), 'light');
  assert.equal(toggledTheme('system', false), 'dark');
  assert.equal(toggledTheme('light', true), 'dark');
  assert.equal(toggledTheme('dark', false), 'light');
});

test('themeButtonView labels the target scheme in Italian', () => {
  assert.deepEqual(themeButtonView('system', true), {
    text: '☀ Chiaro',
    title: 'Passa al tema chiaro',
    effective: 'dark',
  });
  assert.deepEqual(themeButtonView('light', true), {
    text: '☾ Scuro',
    title: 'Passa al tema scuro',
    effective: 'light',
  });
});

test('readStoredTheme, writeStoredTheme, and applyThemeToDocument persist and clear cleanly', () => {
  const storage = fakeStorage();
  const doc = { documentElement: { dataset: {} } };

  assert.equal(readStoredTheme(storage), 'system');
  writeStoredTheme('light', storage);
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'light');
  assert.equal(readStoredTheme(storage), 'light');

  applyThemeToDocument('light', doc);
  assert.equal(doc.documentElement.dataset.theme, 'light');

  writeStoredTheme('system', storage);
  assert.equal(storage.getItem(THEME_STORAGE_KEY), null);
  applyThemeToDocument('system', doc);
  assert.equal(doc.documentElement.dataset.theme, undefined);
});
