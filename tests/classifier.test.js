// Unit tests for background/classifier.js (spec B4, PLAN.md M4.1).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CATEGORY,
  RECLASSIFY_BATCH_SIZE,
  RECLASSIFY_META_KEY,
  classify,
  createReclassifier,
  mergeProgressOnReset,
  nextProgressAfterBatch,
  overrideKey,
  reclassifySessionBlock,
  stepReclassification,
} from '../background/classifier.js';
import { CATEGORIES, DEFAULT_RULES } from '../shared/categories.js';

function session(fields = {}) {
  return {
    id: 's1',
    url: 'https://example.test/page',
    domain: 'example.test',
    title: 'Example Page',
    source: 'tab',
    yt: null,
    ...fields,
  };
}

function ytSession(fields = {}, ytFields = {}) {
  return session({
    url: 'https://www.youtube.com/watch?v=abc123',
    domain: 'youtube.com',
    title: 'Un video qualsiasi',
    source: 'youtube',
    ...fields,
    yt: {
      videoId: 'abc123',
      channel: 'Canale Test',
      channelUrl: 'https://www.youtube.com/@canaletest',
      isShort: false,
      ...ytFields,
    },
  });
}

test('defaults to non classificato when no override or rule matches', () => {
  assert.deepEqual(classify(session(), [], []), {
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
  });
  assert.deepEqual(classify(null, [{ type: 'domain', value: 'example.test', category: 'studio', priority: 10 }], []), {
    category: 'non classificato',
    categorySource: 'default',
  });
});

test('matches each rule type: domain, urlPrefix, ytChannel, keyword', () => {
  const rules = [
    { type: 'domain', value: 'stackoverflow.com', category: 'sviluppo e tecnologia', priority: 10 },
    { type: 'urlPrefix', value: 'https://www.youtube.com/feed/subscriptions', category: 'intrattenimento', priority: 20 },
    { type: 'ytChannel', value: '3Blue1Brown', category: 'studio', priority: 10 },
    { type: 'keyword', value: 'lezione|tutorial|corso', category: 'studio', priority: 10 },
  ];

  // domain
  assert.deepEqual(
    classify(session({ url: 'https://stackoverflow.com/questions/1', domain: 'stackoverflow.com' }), rules, []),
    { category: 'sviluppo e tecnologia', categorySource: 'rule' },
  );

  // urlPrefix
  assert.deepEqual(
    classify(
      session({
        url: 'https://www.youtube.com/feed/subscriptions?bp=1',
        domain: 'youtube.com',
        title: 'Iscrizioni - YouTube',
      }),
      rules,
      [],
    ),
    { category: 'intrattenimento', categorySource: 'rule' },
  );

  // ytChannel (case-insensitive)
  assert.deepEqual(
    classify(ytSession({ title: 'Essence of linear algebra' }, { channel: '3blue1brown' }), rules, []),
    { category: 'studio', categorySource: 'rule' },
  );

  // keyword (case-insensitive, |-separated, on title)
  assert.deepEqual(
    classify(session({ url: 'https://unknown.test/', domain: 'unknown.test', title: 'VIDEO TUTORIAL di fisica' }), rules, []),
    { category: 'studio', categorySource: 'rule' },
  );
});

test('keyword handles empty segments and missing titles without false positives', () => {
  const rules = [{ type: 'keyword', value: 'lezione||corso|', category: 'studio', priority: 10 }];
  assert.deepEqual(classify(session({ title: 'Homepage' }), rules, []), {
    category: 'non classificato',
    categorySource: 'default',
  });
  assert.deepEqual(classify(session({ title: '' }), rules, []), {
    category: 'non classificato',
    categorySource: 'default',
  });
  assert.deepEqual(classify(session({ title: 'Corso base' }), rules, []), {
    category: 'studio',
    categorySource: 'rule',
  });
});

test('domain rules match subdomains and ignore lookalike suffixes', () => {
  const rules = [{ type: 'domain', value: 'stackoverflow.com', category: 'sviluppo e tecnologia', priority: 10 }];

  assert.deepEqual(
    classify(session({ url: 'https://meta.stackoverflow.com/questions', domain: 'meta.stackoverflow.com' }), rules, []),
    { category: 'sviluppo e tecnologia', categorySource: 'rule' },
  );
  assert.deepEqual(
    classify(session({ url: 'https://www.stackoverflow.com/', domain: '' }), rules, []),
    { category: 'sviluppo e tecnologia', categorySource: 'rule' },
  );
  assert.deepEqual(
    classify(session({ url: 'https://notstackoverflow.com/', domain: 'notstackoverflow.com' }), rules, []),
    { category: 'non classificato', categorySource: 'default' },
  );
});

test('highest priority wins between two matching rules', () => {
  const lowFirst = [
    { type: 'domain', value: 'github.com', category: 'sviluppo e tecnologia', priority: 10 },
    { type: 'keyword', value: 'corso|tutorial', category: 'studio', priority: 25 },
  ];
  const highFirst = [...lowFirst].reverse();
  const s = session({ url: 'https://github.com/org/corso-js', domain: 'github.com', title: 'Corso JS' });

  assert.deepEqual(classify(s, lowFirst, []), { category: 'studio', categorySource: 'rule' });
  assert.deepEqual(classify(s, highFirst, []), { category: 'studio', categorySource: 'rule' });

  // On equal priority, a more specific subdomain rule beats its parent domain rule.
  const tiedSubdomain = [
    { type: 'domain', value: 'google.com', category: 'servizi e utilità', priority: 10 },
    { type: 'domain', value: 'mail.google.com', category: 'comunicazione', priority: 10 },
  ];
  assert.deepEqual(
    classify(session({ url: 'https://mail.google.com/mail/u/0/', domain: 'mail.google.com' }), tiedSubdomain, []),
    { category: 'comunicazione', categorySource: 'rule' },
  );
});

test('override beats any matching rule and follows URL -> domain -> channel order', () => {
  const rules = [
    { type: 'ytChannel', value: 'Canale Test', category: 'intrattenimento', priority: 100 },
    { type: 'domain', value: 'example.test', category: 'lavoro', priority: 100 },
  ];

  // Channel override beats ytChannel rule
  const channelOnly = [{ key: overrideKey('channel', 'Canale Test'), category: 'studio' }];
  assert.deepEqual(classify(ytSession(), rules, channelOnly), {
    category: 'studio',
    categorySource: 'override',
  });

  // Domain override beats channel override and rules
  const domainAndChannel = [
    { key: overrideKey('channel', 'Canale Test'), category: 'studio' },
    { key: overrideKey('domain', 'youtube.com'), category: 'musica e podcast' },
  ];
  assert.deepEqual(classify(ytSession(), rules, domainAndChannel), {
    category: 'musica e podcast',
    categorySource: 'override',
  });

  // URL override beats domain and channel overrides (and normalizes tracking params)
  const allOverrides = [
    ...domainAndChannel,
    { key: overrideKey('url', 'https://www.youtube.com/watch?v=abc123&si=tracking'), category: 'informazione' },
  ];
  assert.deepEqual(
    classify(ytSession({ url: 'https://www.youtube.com/watch?v=abc123' }), rules, allOverrides),
    { category: 'informazione', categorySource: 'override' },
  );

  // Plain object map of overrides also works
  assert.deepEqual(
    classify(session(), rules, { [overrideKey('domain', 'www.EXAMPLE.test')]: 'servizi e utilità' }),
    { category: 'servizi e utilità', categorySource: 'override' },
  );
});

test('YouTube order: channel rule beats keyword rule beats youtube.com domain rule regardless of priority', () => {
  const ytDomainRule = { type: 'domain', value: 'youtube.com', category: 'intrattenimento', priority: 100 };
  const keywordRule = { type: 'keyword', value: 'lezione|tutorial', category: 'studio', priority: 50 };
  const channelRule = { type: 'ytChannel', value: 'Tech Channel', category: 'sviluppo e tecnologia', priority: 1 };

  // All three match -> ytChannel wins even with lowest numeric priority
  const allMatch = ytSession(
    { title: 'Tutorial completo' },
    { channel: 'Tech Channel', channelUrl: 'https://www.youtube.com/@tech' },
  );
  assert.deepEqual(classify(allMatch, [ytDomainRule, keywordRule, channelRule], []), {
    category: 'sviluppo e tecnologia',
    categorySource: 'rule',
  });

  // Channel doesn't match, keyword and domain match -> keyword wins even with lower priority than domain
  const keywordMatch = ytSession({ title: 'Lezione di storia' }, { channel: 'Altro Canale' });
  assert.deepEqual(classify(keywordMatch, [ytDomainRule, keywordRule, channelRule], []), {
    category: 'studio',
    categorySource: 'rule',
  });

  // Neither channel nor keyword matches -> youtube.com domain rule wins
  const domainOnly = ytSession({ title: 'Vlog in montagna' }, { channel: 'Altro Canale' });
  assert.deepEqual(classify(domainOnly, [ytDomainRule, keywordRule, channelRule], []), {
    category: 'intrattenimento',
    categorySource: 'rule',
  });
});

test('DEFAULT_RULES: at least 140 valid, unique rules of B4 categories', () => {
  assert.ok(DEFAULT_RULES.length >= 140, `expected >= 140 default rules, got ${DEFAULT_RULES.length}`);
  assert.ok(Object.isFrozen(DEFAULT_RULES));

  const validCategories = new Set(CATEGORIES.map((c) => c.name));
  const validTypes = new Set(['domain', 'urlPrefix', 'ytChannel', 'keyword']);
  const seen = new Set();

  for (const rule of DEFAULT_RULES) {
    assert.ok(Object.isFrozen(rule));
    assert.ok(validTypes.has(rule.type), `unexpected type: ${rule.type}`);
    assert.equal(typeof rule.value, 'string');
    assert.ok(rule.value.trim().length > 0, 'empty rule value');
    assert.ok(validCategories.has(rule.category), `unknown category: ${rule.category}`);
    assert.notEqual(rule.category, DEFAULT_CATEGORY, 'default rules should not assign non classificato');
    assert.ok(Number.isFinite(rule.priority), `non-numeric priority for ${rule.value}`);

    const key = `${rule.type}:${rule.value.trim().toLowerCase()}`;
    assert.ok(!seen.has(key), `duplicate rule: ${key}`);
    seen.add(key);
  }
});

test('DEFAULT_RULES: classifies stackoverflow.com and representative services as expected', () => {
  const cases = [
    [session({ url: 'https://stackoverflow.com/questions/1', domain: 'stackoverflow.com' }), 'sviluppo e tecnologia'],
    [session({ url: 'https://meta.stackoverflow.com/questions/2', domain: 'meta.stackoverflow.com' }), 'sviluppo e tecnologia'],
    [session({ url: 'https://www.google.com/search?q=test', domain: 'google.com' }), 'servizi e utilità'],
    [session({ url: 'https://mail.google.com/mail/u/0/', domain: 'mail.google.com' }), 'comunicazione'],
    [session({ url: 'https://docs.google.com/document/d/1', domain: 'docs.google.com' }), 'lavoro'],
    [session({ url: 'https://scholar.google.com/', domain: 'scholar.google.com' }), 'studio'],
    [session({ url: 'https://www.ansa.it/', domain: 'ansa.it' }), 'informazione'],
    [session({ url: 'https://www.reddit.com/r/italy', domain: 'reddit.com' }), 'social'],
    [session({ url: 'https://www.amazon.it/dp/123', domain: 'amazon.it' }), 'shopping'],
    [session({ url: 'https://aws.amazon.com/console/', domain: 'aws.amazon.com' }), 'sviluppo e tecnologia'],
    [session({ url: 'https://music.youtube.com/watch?v=1', domain: 'music.youtube.com' }), 'musica e podcast'],
    [ytSession({ title: 'Vlog in montagna' }), 'intrattenimento'],
    [ytSession({ title: 'Corso di analisi 1' }), 'studio'],
  ];

  for (const [input, expectedCategory] of cases) {
    assert.deepEqual(classify(input, DEFAULT_RULES, []), {
      category: expectedCategory,
      categorySource: 'rule',
    }, input.url);
  }
});

// --- Reclassification (M4.3) -------------------------------------------------

function makeFakeReclassifyStore({ sessions = [], rules = [], overrides = [] } = {}) {
  const sessionMap = new Map(sessions.map((s) => [s.id, structuredClone(s)]));
  const meta = new Map();
  const recomputedDays = [];
  const announcedDays = [];
  const batchSizesRead = [];
  const updateKeySets = [];

  function sortedSessions() {
    return [...sessionMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  return {
    sessionMap,
    meta,
    rules,
    overrides,
    recomputedDays,
    announcedDays,
    batchSizesRead,
    updateKeySets,
    store: {
      async resetProgress() {
        const prev = meta.get(RECLASSIFY_META_KEY);
        if (sessionMap.size === 0 && !prev) return false;
        meta.set(RECLASSIFY_META_KEY, mergeProgressOnReset(prev));
        return true;
      },
      async step(batchSize) {
        return stepReclassification(
          {
            getProgress: () => meta.get(RECLASSIFY_META_KEY),
            setProgress: (value) => meta.set(RECLASSIFY_META_KEY, value),
            clearProgress: () => meta.delete(RECLASSIFY_META_KEY),
            readSessionBatch(lastId, limit) {
              const all = sortedSessions();
              const filtered = lastId == null ? all : all.filter((s) => s.id > lastId);
              const slice = filtered.slice(0, limit).map((s) => structuredClone(s));
              batchSizesRead.push(slice.length);
              return slice;
            },
            readRules: () => rules,
            readOverrides: () => overrides,
            applySessionUpdates(updates) {
              for (const { key, changes } of updates) {
                updateKeySets.push(Object.keys(changes).sort());
                const existing = sessionMap.get(key);
                if (existing) sessionMap.set(key, { ...existing, ...changes });
              }
            },
            recomputeSummaries(days) {
              recomputedDays.push(...days);
            },
          },
          batchSize,
        );
      },
      announce(days) {
        announcedDays.push(...days);
      },
    },
  };
}

test('reclassifySessionBlock returns only changed sessions with only category and categorySource', () => {
  const unchanged = session({
    id: 's-unchanged',
    day: '2026-11-27',
    domain: 'other.test',
    url: 'https://other.test/',
    category: 'non classificato',
    categorySource: 'default',
  });
  const changed = session({
    id: 's-changed',
    day: '2026-11-28',
    domain: 'example.test',
    url: 'https://example.test/',
    category: 'non classificato',
    categorySource: 'default',
  });
  const overrides = [{ key: overrideKey('domain', 'example.test'), category: 'studio' }];

  const result = reclassifySessionBlock([unchanged, changed], [], overrides);
  assert.deepEqual(result, {
    updates: [{ key: 's-changed', changes: { category: 'studio', categorySource: 'override' } }],
    touchedDays: ['2026-11-28'],
  });
});

test('createReclassifier processes 1200 sessions in blocks of 500, updates only category fields, and recomputes touched days', async () => {
  assert.equal(RECLASSIFY_BATCH_SIZE, 500);
  const days = ['2026-11-27', '2026-11-28', '2026-11-29'];
  const sessions = [];
  for (let i = 0; i < 1200; i++) {
    const day = days[i % 3];
    sessions.push({
      id: `id-${String(i).padStart(4, '0')}`,
      start: 1_700_000_000_000 + i * 60_000,
      end: 1_700_000_030_000 + i * 60_000,
      durationSec: 30,
      day,
      device: 'pc',
      source: 'tab',
      url: 'https://example.test/page',
      domain: 'example.test',
      title: `Page ${i}`,
      mode: 'foreground',
      timePrecision: 'exact',
      estimated: false,
      category: 'non classificato',
      categorySource: 'default',
      yt: null,
      updatedAt: 1_700_000_030_000 + i * 60_000,
    });
  }
  const untouchedSession = {
    ...sessions[0],
    id: 'zz-untouched',
    day: '2026-11-26',
    url: 'https://other.test/',
    domain: 'other.test',
  };
  sessions.push(untouchedSession);

  const overrides = [{ key: overrideKey('domain', 'example.test'), category: 'studio' }];
  const fake = makeFakeReclassifyStore({ sessions, overrides });
  const reclassifier = createReclassifier({ store: fake.store });

  await reclassifier.schedule();

  assert.deepEqual(fake.batchSizesRead, [500, 500, 201]);
  assert.equal(fake.updateKeySets.length, 1200);
  for (const keys of fake.updateKeySets) {
    assert.deepEqual(keys, ['category', 'categorySource']);
  }
  for (let i = 0; i < 1200; i++) {
    const id = `id-${String(i).padStart(4, '0')}`;
    const original = sessions[i];
    const updated = fake.sessionMap.get(id);
    assert.deepEqual(updated, { ...original, category: 'studio', categorySource: 'override' });
  }
  assert.deepEqual(fake.sessionMap.get('zz-untouched'), untouchedSession);
  assert.deepEqual([...fake.recomputedDays].sort(), [...days].sort());
  assert.deepEqual([...fake.announcedDays].sort(), [...days].sort());
  assert.equal(fake.meta.get(RECLASSIFY_META_KEY), undefined);
});

test('createReclassifier resumes an interrupted run from meta after worker restart', async () => {
  const sessions = [];
  for (let i = 0; i < 1200; i++) {
    const day = i < 500 ? '2026-11-27' : i < 1000 ? '2026-11-28' : '2026-11-29';
    sessions.push({
      id: `id-${String(i).padStart(4, '0')}`,
      day,
      url: 'https://example.test/',
      domain: 'example.test',
      title: 'Example',
      source: 'tab',
      yt: null,
      category: 'non classificato',
      categorySource: 'default',
    });
  }
  const overrides = [{ key: overrideKey('domain', 'example.test'), category: 'studio' }];
  const fake = makeFakeReclassifyStore({ sessions, overrides });

  // Simulate an interrupted worker that finished block 1 and stopped.
  await fake.store.resetProgress();
  const firstStep = await fake.store.step(RECLASSIFY_BATCH_SIZE);
  assert.equal(firstStep.done, false);
  assert.deepEqual(fake.meta.get(RECLASSIFY_META_KEY), {
    phase: 'sessions',
    lastId: 'id-0499',
    touchedDays: ['2026-11-27'],
    generation: 1,
  });

  // New worker starts up and resumes from meta.
  fake.batchSizesRead.length = 0;
  const restarted = createReclassifier({ store: fake.store });
  await restarted.resume();

  assert.deepEqual(fake.batchSizesRead, [500, 200]);
  for (const s of fake.sessionMap.values()) {
    assert.equal(s.category, 'studio');
    assert.equal(s.categorySource, 'override');
  }
  assert.deepEqual([...fake.recomputedDays].sort(), ['2026-11-27', '2026-11-28', '2026-11-29']);
  assert.equal(fake.meta.get(RECLASSIFY_META_KEY), undefined);
});

test('createReclassifier restarts from first session while keeping touchedDays if rules change mid-run', async () => {
  const sessions = [];
  for (let i = 0; i < 700; i++) {
    sessions.push({
      id: `id-${String(i).padStart(4, '0')}`,
      day: i < 500 ? '2026-11-27' : '2026-11-28',
      url: 'https://example.test/',
      domain: 'example.test',
      title: 'Example',
      source: 'tab',
      yt: null,
      category: 'non classificato',
      categorySource: 'default',
    });
  }
  const fake = makeFakeReclassifyStore({
    sessions,
    overrides: [{ key: overrideKey('domain', 'example.test'), category: 'studio' }],
  });

  // Block 1 runs under override -> 'studio', touching 2026-11-27.
  await fake.store.resetProgress();
  await fake.store.step(RECLASSIFY_BATCH_SIZE);
  assert.deepEqual(fake.meta.get(RECLASSIFY_META_KEY), {
    phase: 'sessions',
    lastId: 'id-0499',
    touchedDays: ['2026-11-27'],
    generation: 1,
  });

  // Override changes mid-run to 'lavoro': cursor resets to null, touchedDays preserved.
  fake.overrides.splice(0, 1, { key: overrideKey('domain', 'example.test'), category: 'lavoro' });
  const reclassifier = createReclassifier({ store: fake.store });
  await reclassifier.schedule();

  for (const s of fake.sessionMap.values()) {
    assert.equal(s.category, 'lavoro');
    assert.equal(s.categorySource, 'override');
  }
  assert.deepEqual([...fake.recomputedDays].sort(), ['2026-11-27', '2026-11-28']);
  assert.equal(fake.meta.get(RECLASSIFY_META_KEY), undefined);
});

test('nextProgressAfterBatch advances cursor for full blocks and finishes on partial or exact end', () => {
  const fullBatch = Array.from({ length: 500 }, (_, i) => ({ id: `id-${i}` }));
  assert.deepEqual(
    nextProgressAfterBatch({ phase: 'sessions', lastId: null, touchedDays: ['2026-11-27'], generation: 2 }, fullBatch, ['2026-11-28'], 500),
    { phase: 'sessions', lastId: 'id-499', touchedDays: ['2026-11-27', '2026-11-28'], generation: 2 },
  );
  assert.equal(
    nextProgressAfterBatch({ phase: 'sessions', lastId: 'id-499', touchedDays: [], generation: 2 }, [], [], 500),
    null,
  );
  assert.deepEqual(
    nextProgressAfterBatch({ phase: 'sessions', lastId: 'id-499', touchedDays: ['2026-11-27'], generation: 2 }, [], [], 500),
    { phase: 'summaries', lastId: null, touchedDays: ['2026-11-27'], generation: 2 },
  );
});

test('createReclassifier resumes an interrupted summaries phase and clears meta when empty', async () => {
  const emptyFake = makeFakeReclassifyStore({ sessions: [] });
  const emptyReclassifier = createReclassifier({ store: emptyFake.store });
  await emptyReclassifier.schedule();
  assert.equal(emptyFake.meta.has(RECLASSIFY_META_KEY), false);

  const fake = makeFakeReclassifyStore({ sessions: [] });
  fake.meta.set(RECLASSIFY_META_KEY, {
    phase: 'summaries',
    lastId: null,
    touchedDays: ['2026-11-27', '2026-11-28'],
    generation: 1,
  });
  const reclassifier = createReclassifier({ store: fake.store });
  await reclassifier.resume();
  assert.deepEqual(fake.recomputedDays, ['2026-11-27', '2026-11-28']);
  assert.deepEqual(fake.announcedDays, ['2026-11-27', '2026-11-28']);
  assert.equal(fake.meta.has(RECLASSIFY_META_KEY), false);
});
