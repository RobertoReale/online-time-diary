import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RULE_TYPES,
  assignableCategories,
  buildColorMap,
  filterRules,
  parseOverrideEntry,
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
} from '../dashboard/categories-model.js';
import { CATEGORIES, OTHER_CATEGORY_COLOR } from '../shared/categories.js';
import { DEFAULT_CATEGORY, overrideKey } from '../background/classifier.js';

function makeSession(overrides = {}) {
  const start = new Date(2026, 10, 29, 10, 0).getTime();
  const end = start + 60_000;
  return {
    id: 's1',
    start,
    end,
    durationSec: 60,
    day: '2026-11-29',
    device: 'pc',
    source: 'tab',
    url: 'https://example.test/page',
    domain: 'example.test',
    title: 'Example Page',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
    yt: null,
    updatedAt: end,
    ...overrides,
  };
}

test('unclassifiedQueue groups unclassified domains and YouTube channels by total time descending', () => {
  const t0 = new Date(2026, 10, 29, 9, 0).getTime();
  const sessions = [
    makeSession({ id: '1', start: t0, end: t0 + 120_000, domain: 'www.alpha.test', url: 'https://www.alpha.test/a', title: 'Alpha A' }),
    makeSession({ id: '2', start: t0 + 200_000, end: t0 + 260_000, domain: 'alpha.test', url: 'https://alpha.test/b', title: 'Alpha B' }),
    makeSession({
      id: '3',
      start: t0 + 300_000,
      end: t0 + 600_000,
      source: 'youtube',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=v1',
      title: 'Lesson 1',
      yt: { videoId: 'v1', channel: 'Canale Alfa', channelUrl: '/@alfa', isShort: false, videoDurationSec: 300, watchedSec: 250, maxPositionSec: 250 },
    }),
    makeSession({
      id: '4',
      start: t0 + 700_000,
      end: t0 + 730_000,
      domain: 'classified.test',
      category: 'studio',
      categorySource: 'rule',
    }),
    makeSession({
      id: '5',
      start: t0 + 800_000,
      end: t0 + 850_000,
      domain: 'beta.test',
      url: 'https://beta.test/',
      title: 'Beta',
    }),
  ];

  const queue = unclassifiedQueue(sessions);
  assert.deepEqual(
    queue.map((item) => ({ kind: item.kind, value: item.value, overrideKey: item.overrideKey, totalSec: item.totalSec, sessionCount: item.sessionCount })),
    [
      { kind: 'channel', value: 'Canale Alfa', overrideKey: 'channel:Canale Alfa', totalSec: 300, sessionCount: 1 },
      { kind: 'domain', value: 'alpha.test', overrideKey: 'domain:alpha.test', totalSec: 180, sessionCount: 2 },
      { kind: 'domain', value: 'beta.test', overrideKey: 'domain:beta.test', totalSec: 50, sessionCount: 1 },
    ],
  );
  assert.equal(queue[1].sampleTitle, 'Alpha B');
});

test('unclassifiedQueue excludes items that already have an assigned override pending reclassification', () => {
  const sessions = [
    makeSession({ id: '1', domain: 'site-a.test', url: 'https://site-a.test/' }),
    makeSession({
      id: '2',
      source: 'youtube',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=abc',
      yt: { videoId: 'abc', channel: 'Mio Canale' },
    }),
    makeSession({ id: '3', domain: 'site-b.test', url: 'https://site-b.test/' }),
  ];
  const overrides = [
    { key: overrideKey('domain', 'site-a.test'), category: 'studio' },
    { key: overrideKey('channel', 'mio canale'), category: 'lavoro' },
  ];

  const queue = unclassifiedQueue(sessions, overrides);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].value, 'site-b.test');
});

test('resolveCategories merges defaults, stored colours, custom categories and rule/override categories', () => {
  const stored = [
    { name: 'studio', color: '#112233' },
    { name: 'progetto personale', color: '#44aa77' },
  ];
  const rules = [{ id: 1, type: 'domain', value: 'x.test', category: 'da regola', priority: 10 }];
  const overrides = [{ key: 'domain:y.test', category: 'da correzione' }];

  const resolved = resolveCategories(stored, rules, overrides);
  assert.equal(resolved[0].name, CATEGORIES[0].name);
  assert.equal(resolved[0].color, '#112233');
  assert.equal(resolved[0].isDefault, true);
  assert.equal(resolved[0].defaultColor, CATEGORIES[0].color);

  const custom = resolved.find((c) => c.name === 'progetto personale');
  assert.deepEqual(custom, { name: 'progetto personale', color: '#44aa77', isDefault: false, defaultColor: null });

  const fromRule = resolved.find((c) => c.name === 'da regola');
  assert.equal(fromRule.color, OTHER_CATEGORY_COLOR);

  const fromOverride = resolved.find((c) => c.name === 'da correzione');
  assert.equal(fromOverride.color, OTHER_CATEGORY_COLOR);

  const colorMap = buildColorMap(resolved);
  assert.equal(resolveCategoryColor('studio', colorMap), '#112233');
  assert.equal(resolveCategoryColor('progetto personale', colorMap), '#44aa77');
  assert.equal(resolveCategoryColor('sconosciuta', colorMap), OTHER_CATEGORY_COLOR);

  assert.equal(assignableCategories(resolved).some((c) => c.name === DEFAULT_CATEGORY), false);
  assert.equal(serializeCategoriesMeta(resolved).every((c) => Object.keys(c).length === 2), true);
});

test('validateNewCategory rejects blank and duplicate names (case-insensitive)', () => {
  const existing = resolveCategories();
  assert.equal(validateNewCategory('   ', '#123456', existing).ok, false);
  assert.equal(validateNewCategory('Studio', '#123456', existing).ok, false);
  const created = validateNewCategory('  Ricerca ', '#ABCDEF', existing);
  assert.deepEqual(created, { ok: true, category: { name: 'Ricerca', color: '#abcdef' } });
});

test('sortRules orders by priority descending, then category, type, value, id', () => {
  const rules = [
    { id: 1, type: 'domain', value: 'b.test', category: 'studio', priority: 10 },
    { id: 2, type: 'domain', value: 'a.test', category: 'studio', priority: 20 },
    { id: 3, type: 'keyword', value: 'corso', category: 'lavoro', priority: 10 },
    { id: 4, type: 'domain', value: 'a.test', category: 'lavoro', priority: 10 },
  ];
  assert.deepEqual(
    sortRules(rules).map((r) => r.id),
    [2, 4, 3, 1],
  );
});

test('filterRules matches value, category, type and Italian type label case-insensitively', () => {
  const rules = [
    { id: 1, type: 'domain', value: 'stackoverflow.com', category: 'sviluppo e tecnologia', priority: 10 },
    { id: 2, type: 'ytChannel', value: 'Prof Barbero', category: 'studio', priority: 20 },
    { id: 3, type: 'keyword', value: 'corso|lezione', category: 'studio', priority: 5 },
  ];
  assert.deepEqual(filterRules(rules, 'STACK').map((r) => r.id), [1]);
  assert.deepEqual(filterRules(rules, 'canale youtube').map((r) => r.id), [2]);
  assert.deepEqual(filterRules(rules, 'studio').map((r) => r.id), [2, 3]);
  assert.equal(RULE_TYPES.length, 4);
  assert.equal(ruleTypeLabel('urlPrefix'), 'Prefisso URL');
});

test('validateRuleInput trims value, parses priority, and rejects invalid inputs', () => {
  assert.equal(validateRuleInput({ type: 'invalid', value: 'x', category: 'studio', priority: 10 }).ok, false);
  assert.equal(validateRuleInput({ type: 'domain', value: '  ', category: 'studio', priority: 10 }).ok, false);
  assert.equal(validateRuleInput({ type: 'domain', value: 'x.test', category: '', priority: 10 }).ok, false);
  assert.equal(validateRuleInput({ type: 'domain', value: 'x.test', category: 'studio', priority: 'abc' }).ok, false);
  assert.deepEqual(
    validateRuleInput({ type: 'domain', value: ' x.test ', category: 'studio', priority: '25' }),
    { ok: true, rule: { type: 'domain', value: 'x.test', category: 'studio', priority: 25 } },
  );
  assert.deepEqual(
    validateRuleInput({ type: 'keyword', value: 'lezione', category: 'studio', priority: '' }),
    { ok: true, rule: { type: 'keyword', value: 'lezione', category: 'studio', priority: 10 } },
  );
});

test('parseOverrideEntry and sortOverrides format domain, channel and url overrides', () => {
  assert.deepEqual(parseOverrideEntry({ key: 'domain:example.test', category: 'studio' }), {
    key: 'domain:example.test',
    kind: 'domain',
    kindLabel: 'Dominio',
    value: 'example.test',
    category: 'studio',
  });
  const sorted = sortOverrides([
    { key: 'url:https://example.test/a', category: 'lavoro' },
    { key: 'domain:b.test', category: 'studio' },
    { key: 'channel:Canale A', category: 'intrattenimento' },
  ]);
  assert.deepEqual(
    sorted.map((o) => o.kind),
    ['channel', 'domain', 'url'],
  );
});

function channelVideo(id, channel, minutes, fields = {}) {
  const start = new Date(2026, 10, 29, 10, 0).getTime() + Number(id) * 3_600_000;
  return makeSession({
    id,
    start,
    end: start + minutes * 60_000,
    durationSec: minutes * 60,
    source: 'takeout',
    estimated: true,
    url: `https://www.youtube.com/watch?v=v${id}`,
    domain: 'youtube.com',
    title: `Video ${id}`,
    category: 'intrattenimento',
    categorySource: 'rule',
    yt: { videoId: `v${id}`, channel, isShort: false, watchedSec: null },
    ...fields,
  });
}

test('channelReviewQueue lists the channels a general rule classified, longest first, with their category', () => {
  const sessions = [
    channelVideo('1', '3Blue1Brown', 20),
    channelVideo('2', '3blue1brown', 15, { title: 'Lezione di analisi', category: 'studio' }),
    channelVideo('3', 'Comedy Club', 10),
    channelVideo('4', 'Decided', 50, { categorySource: 'override' }),
    channelVideo('5', 'Corrected', 40),
    channelVideo('6', 'By Rule', 30),
    channelVideo('7', 'Unknown', 25, { category: DEFAULT_CATEGORY, categorySource: 'default' }),
    makeSession({ id: '8', category: 'studio', categorySource: 'rule' }),
  ];
  const overrides = [{ key: overrideKey('channel', 'Corrected'), category: 'studio' }];
  const rules = [{ id: 1, type: 'ytChannel', value: 'By Rule', category: 'studio', priority: 10 }];
  const { items, total } = channelReviewQueue(sessions, overrides, rules);
  assert.equal(total, 2);
  assert.deepEqual(
    items.map(({ value, totalSec, sessionCount, category, overrideKey: key, kind }) => ({ value, totalSec, sessionCount, category, key, kind })),
    [
      { value: '3blue1brown', totalSec: 2100, sessionCount: 2, category: 'intrattenimento', key: 'channel:3blue1brown', kind: 'channel' },
      { value: 'Comedy Club', totalSec: 600, sessionCount: 1, category: 'intrattenimento', key: 'channel:Comedy Club', kind: 'channel' },
    ],
  );
  assert.equal(items[0].sampleTitle, 'Lezione di analisi');
});

test('channelReviewQueue keeps the first `limit` channels and counts them all', () => {
  const sessions = Array.from({ length: 5 }, (_, i) => channelVideo(String(i + 1), `Channel ${i + 1}`, i + 1));
  const { items, total } = channelReviewQueue(sessions, [], [], 2);
  assert.equal(total, 5);
  assert.deepEqual(items.map((item) => item.value), ['Channel 5', 'Channel 4']);
});
