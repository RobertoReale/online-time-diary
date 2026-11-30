// The categories and initial rules of spec B4 ("Categorie predefinite", "Organizzazione
// automatica") and their colours: one fixed colour per category, the same in every view
// and in light and dark mode (spec B5, style paragraph). Pure: no chrome.*, document or
// network.

/** The default categories, in the spec's order, each with its colour. */
export const CATEGORIES = Object.freeze(
  [
    { name: 'studio', color: '#4e79a7' },
    { name: 'lavoro', color: '#9c755f' },
    { name: 'sviluppo e tecnologia', color: '#59a14f' },
    { name: 'informazione', color: '#edc948' },
    { name: 'intrattenimento', color: '#e15759' },
    { name: 'social', color: '#ff9da7' },
    { name: 'musica e podcast', color: '#b07aa1' },
    { name: 'comunicazione', color: '#f28e2b' },
    { name: 'shopping', color: '#d37295' },
    { name: 'servizi e utilità', color: '#76b7b2' },
    { name: 'non classificato', color: '#bab0ac' },
  ].map((category) => Object.freeze(category)),
);

/** The colour of a category that is not in CATEGORIES (e.g. one the user adds later). */
export const OTHER_CATEGORY_COLOR = '#7f7f7f';

const COLORS = new Map(CATEGORIES.map(({ name, color }) => [name, color]));

/** The fixed colour of `name`, or OTHER_CATEGORY_COLOR for a category not listed. */
export function categoryColor(name) {
  return COLORS.get(name) ?? OTHER_CATEGORY_COLOR;
}

function rule(type, value, category, priority) {
  return Object.freeze({ type, value, category, priority });
}

function domainRules(category, values, priority = 10) {
  return values.map((value) => rule('domain', value, category, priority));
}

/**
 * Initial classification rules seeded into `rules` on install when empty (spec B4).
 * Specific subdomains use priority 20, generic domains priority 10, title keywords
 * priority 5 (on YouTube, keyword rules still beat domain rules by rule type order).
 */
export const DEFAULT_RULES = Object.freeze([
  // Google services
  ...domainRules('servizi e utilità', ['google.com', 'google.it']),
  ...domainRules(
    'servizi e utilità',
    ['translate.google.com', 'maps.google.com', 'photos.google.com', 'keep.google.com'],
    20,
  ),
  ...domainRules('comunicazione', ['mail.google.com', 'meet.google.com', 'chat.google.com'], 20),
  ...domainRules('lavoro', ['docs.google.com', 'sheets.google.com', 'slides.google.com', 'drive.google.com', 'calendar.google.com'], 20),
  ...domainRules('studio', ['classroom.google.com', 'scholar.google.com'], 20),
  ...domainRules('sviluppo e tecnologia', ['colab.research.google.com', 'console.cloud.google.com', 'firebase.google.com', 'gemini.google.com'], 20),
  ...domainRules('informazione', ['news.google.com'], 20),

  // YouTube (domain, subdomains, URL prefixes, title keywords)
  ...domainRules('intrattenimento', ['youtube.com', 'youtu.be']),
  ...domainRules('musica e podcast', ['music.youtube.com'], 20),
  ...domainRules('lavoro', ['studio.youtube.com'], 20),
  rule('urlPrefix', 'https://www.youtube.com/feed/subscriptions', 'intrattenimento', 20),
  rule('urlPrefix', 'https://www.youtube.com/feed/courses', 'studio', 20),
  rule('urlPrefix', 'https://www.youtube.com/podcasts', 'musica e podcast', 20),
  rule('keyword', 'lezione|tutorial|corso|spiegazione|università|lecture|documentario', 'studio', 5),
  rule('keyword', 'programmazione|coding|javascript|python|typescript|linux|docker|react', 'sviluppo e tecnologia', 5),
  rule('keyword', 'telegiornale|notizie|rassegna stampa|inchiesta|approfondimento', 'informazione', 5),
  rule('keyword', 'podcast|playlist|album completo|live session|lofi|lo-fi', 'musica e podcast', 5),

  // Development tools
  ...domainRules('sviluppo e tecnologia', [
    'stackoverflow.com',
    'stackexchange.com',
    'github.com',
    'gitlab.com',
    'bitbucket.org',
    'developer.mozilla.org',
    'nodejs.org',
    'npmjs.com',
    'pypi.org',
    'python.org',
    'rust-lang.org',
    'crates.io',
    'go.dev',
    'typescriptlang.org',
    'react.dev',
    'vuejs.org',
    'docker.com',
    'kubernetes.io',
    'vercel.com',
    'netlify.com',
    'cloudflare.com',
    'news.ycombinator.com',
    'dev.to',
    'huggingface.co',
    'chatgpt.com',
    'claude.ai',
    'codepen.io',
  ]),
  ...domainRules('sviluppo e tecnologia', ['aws.amazon.com', 'learn.microsoft.com', 'developer.chrome.com'], 20),

  // Study and reference
  ...domainRules('studio', [
    'wikipedia.org',
    'treccani.it',
    'coursera.org',
    'edx.org',
    'udemy.com',
    'khanacademy.org',
    'duolingo.com',
    'quizlet.com',
    'ankiweb.net',
    'arxiv.org',
    'wolframalpha.com',
    'skuola.net',
    'studenti.it',
    'youmath.it',
    'wordreference.com',
  ]),

  // Work and productivity
  ...domainRules('lavoro', [
    'notion.so',
    'trello.com',
    'asana.com',
    'atlassian.net',
    'figma.com',
    'canva.com',
    'miro.com',
    'linear.app',
    'clickup.com',
    'dropbox.com',
    'office.com',
    'sharepoint.com',
    'linkedin.com',
  ]),
  ...domainRules('lavoro', ['onedrive.live.com'], 20),

  // Italian newspapers and news
  ...domainRules('informazione', [
    'ansa.it',
    'corriere.it',
    'repubblica.it',
    'ilsole24ore.com',
    'ilpost.it',
    'lastampa.it',
    'ilfattoquotidiano.it',
    'open.online',
    'fanpage.it',
    'agi.it',
    'adnkronos.com',
    'rainews.it',
    'ilmessaggero.it',
    'ilgiornale.it',
    'pagellapolitica.it',
    'bbc.com',
    'theguardian.com',
    'reuters.com',
  ]),
  ...domainRules('informazione', ['tgcom24.mediaset.it', 'skytg24.sky.it'], 20),

  // Mail and communication
  ...domainRules('comunicazione', [
    'libero.it',
    'virgilio.it',
    'proton.me',
    'tiscali.it',
    'whatsapp.com',
    'telegram.org',
    'discord.com',
    'slack.com',
    'zoom.us',
    'signal.org',
  ]),
  ...domainRules(
    'comunicazione',
    ['outlook.live.com', 'outlook.office.com', 'pec.aruba.it', 'web.whatsapp.com', 'web.telegram.org', 'teams.microsoft.com'],
    20,
  ),

  // Social networks
  ...domainRules('social', [
    'instagram.com',
    'facebook.com',
    'x.com',
    'twitter.com',
    'tiktok.com',
    'reddit.com',
    'threads.net',
    'pinterest.com',
    'bsky.app',
    'mastodon.social',
  ]),

  // Entertainment
  ...domainRules('intrattenimento', [
    'netflix.com',
    'primevideo.com',
    'disneyplus.com',
    'twitch.tv',
    'raiplay.it',
    'nowtv.it',
    'dazn.com',
    'imdb.com',
    'steampowered.com',
    'chess.com',
  ]),
  ...domainRules('intrattenimento', ['mediasetinfinity.mediaset.it'], 20),

  // Music and podcasts
  ...domainRules('musica e podcast', [
    'spotify.com',
    'soundcloud.com',
    'bandcamp.com',
    'deezer.com',
    'tidal.com',
    'audible.it',
    'spreaker.com',
  ]),
  ...domainRules('musica e podcast', ['open.spotify.com', 'music.apple.com'], 20),

  // E-commerce
  ...domainRules('shopping', [
    'amazon.it',
    'amazon.com',
    'ebay.it',
    'ebay.com',
    'subito.it',
    'vinted.it',
    'zalando.it',
    'ikea.com',
    'mediaworld.it',
    'unieuro.it',
    'decathlon.it',
    'aliexpress.com',
    'booking.com',
  ]),

  // Services and utilities
  ...domainRules('servizi e utilità', [
    'poste.it',
    'spid.gov.it',
    'inps.it',
    'agenziaentrate.gov.it',
    'trenitalia.com',
    'italotreno.it',
    '3bmeteo.com',
    'ilmeteo.it',
    'paypal.com',
    'revolut.com',
    'pagopa.gov.it',
    'io.italia.it',
    'deepl.com',
    'speedtest.net',
  ]),
]);
