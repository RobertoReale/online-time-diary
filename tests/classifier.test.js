// Unit tests for background/classifier.js (spec B4, PLAN.md M4.1).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CATEGORY, classify, overrideKey } from '../background/classifier.js';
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
