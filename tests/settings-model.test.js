import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SYNC_META_KEYS,
  OTHER_COMPUTERS_NOTE,
  HISTORY_UNSUPPORTED_TEXT,
  YT_NO_VIDEOS_WARNING_TEXT,
  formatWhen,
  reasonText,
  syncSources,
  privacyFormValues,
  readPrivacyForm,
  PAUSE_CHOICES,
  pauseUntilForChoice,
  RETENTION_OPTIONS,
  retentionFormValue,
  readRetentionForm,
  formatDay,
  retentionText,
  retentionConfirmText,
  retentionDoneText,
  readDeletion,
  deletionConfirmText,
  deletionDoneText,
} from '../dashboard/settings-model.js';

/** Local times (unit tests use local Date constructors, PLAN.md 1). */
const NOW = new Date(2026, 10, 30, 16, 0).getTime();
const TODAY_1540 = new Date(2026, 10, 30, 15, 40).getTime();
const YESTERDAY_0905 = new Date(2026, 10, 29, 9, 5).getTime();
const EARLIER = new Date(2026, 10, 27, 21, 0).getTime();

test('SYNC_META_KEYS are the keys the two sync modules write', () => {
  assert.deepEqual(SYNC_META_KEYS, [
    'lastHistorySync',
    'historySyncUnsupported',
    'ytHistoryLastRead',
    'lastYtHistoryVideoAt',
    'ytHistoryNoVideosWarning',
  ]);
});

test('formatWhen: today, yesterday, an earlier date, never', () => {
  assert.equal(formatWhen(TODAY_1540, NOW), 'oggi alle 15:40');
  assert.equal(formatWhen(YESTERDAY_0905, NOW), 'ieri alle 09:05');
  assert.equal(formatWhen(EARLIER, NOW), 'il 27/11/2026 alle 21:00');
  assert.equal(formatWhen(undefined, NOW), 'mai');
  assert.equal(formatWhen(null, NOW), 'mai');
  // Yesterday across a month and a year boundary.
  assert.equal(
    formatWhen(new Date(2026, 11, 31, 23, 59).getTime(), new Date(2027, 0, 1, 0, 1).getTime()),
    'ieri alle 23:59',
  );
});

test('reasonText: every reason the YouTube sync stores, in Italian', () => {
  assert.equal(reasonText('signed-out'), "non risulta l'accesso a YouTube");
  assert.equal(reasonText('no-videos'), 'la pagina non contiene video');
  assert.equal(reasonText('no-initial-data'), 'la pagina non ha il formato atteso');
  assert.equal(reasonText('request-failed'), 'la richiesta non è riuscita');
  assert.equal(reasonText('no-youtube-tab'), 'nessuna scheda di YouTube aperta');
  assert.equal(reasonText('no-content-script'), 'la scheda di YouTube non ha risposto (prova a ricaricarla)');
  assert.equal(reasonText('http-503'), "YouTube ha risposto con l'errore 503");
  assert.equal(reasonText('something-new'), 'something-new');
  assert.equal(reasonText(null), 'motivo sconosciuto');
});

test('syncSources: nothing read yet', () => {
  const [history, youtube] = syncSources({}, NOW);
  assert.equal(history.key, 'chrome-sync');
  assert.equal(history.lastRead, 'mai');
  assert.deepEqual(history.warnings, []);
  assert.equal(youtube.key, 'yt-account');
  assert.equal(youtube.lastRead, 'mai');
  assert.deepEqual(youtube.details, ['Ultima lettura con almeno un video: mai.']);
  assert.deepEqual(youtube.warnings, []);
  assert.deepEqual(syncSources(undefined, NOW).map((s) => s.lastRead), ['mai', 'mai']);
});

test('syncSources: last reads and a successful YouTube read', () => {
  const [history, youtube] = syncSources(
    {
      lastHistorySync: TODAY_1540,
      historySyncUnsupported: false,
      ytHistoryLastRead: { at: TODAY_1540, mode: 'worker', videos: 12, written: 1, reasons: { worker: null, tab: null } },
      lastYtHistoryVideoAt: TODAY_1540,
      ytHistoryNoVideosWarning: false,
    },
    NOW,
  );
  assert.equal(history.lastRead, 'oggi alle 15:40');
  assert.deepEqual(history.warnings, []);
  assert.equal(youtube.lastRead, 'oggi alle 15:40');
  assert.deepEqual(youtube.details, [
    'Letta direttamente: 12 video trovati, 1 nuovo registrato.',
    'Ultima lettura con almeno un video: oggi alle 15:40.',
  ]);
  const [, viaTab] = syncSources(
    { ytHistoryLastRead: { at: TODAY_1540, mode: 'tab', videos: 1, written: 0, reasons: { worker: 'signed-out', tab: null } } },
    NOW,
  );
  assert.equal(viaTab.details[0], 'Letta tramite una scheda di YouTube aperta: 1 video trovato, 0 nuovi registrati.');
});

test('syncSources: the unsupported flag, a read without videos and the 24-hour warning', () => {
  const [history, youtube] = syncSources(
    {
      lastHistorySync: EARLIER,
      historySyncUnsupported: true,
      ytHistoryLastRead: {
        at: TODAY_1540,
        mode: null,
        videos: 0,
        written: 0,
        reasons: { worker: 'signed-out', tab: 'no-youtube-tab' },
      },
      lastYtHistoryVideoAt: YESTERDAY_0905,
      ytHistoryNoVideosWarning: true,
    },
    NOW,
  );
  assert.equal(history.lastRead, 'il 27/11/2026 alle 21:00');
  assert.deepEqual(history.warnings, [HISTORY_UNSUPPORTED_TEXT]);
  assert.deepEqual(youtube.details, [
    'Nessun video trovato.',
    "Lettura diretta: non risulta l'accesso a YouTube.",
    'Lettura da una scheda di YouTube: nessuna scheda di YouTube aperta.',
    'Ultima lettura con almeno un video: ieri alle 09:05.',
  ]);
  assert.deepEqual(youtube.warnings, [YT_NO_VIDEOS_WARNING_TEXT]);
  assert.match(YT_NO_VIDEOS_WARNING_TEXT, /24 ore/);
});

test('the note on other computers says they would count as "telefono"', () => {
  assert.match(OTHER_COMPUTERS_NOTE, /altri computer/);
  assert.match(OTHER_COMPUTERS_NOTE, /"telefono"/);
});

// --- Privacy form ------------------------------------------------------------------------

test('privacyFormValues: the defaults are empty lists, file:// off and 3 seconds', () => {
  assert.deepEqual(privacyFormValues(undefined), { blacklist: '', domainOnly: '', trackFile: false, minSessionSec: '3' });
  assert.deepEqual(
    privacyFormValues({ blacklist: ['a.test', 'b.test'], domainOnly: ['banca.it'], trackFile: true, minSessionSec: 5 }),
    { blacklist: 'a.test\nb.test', domainOnly: 'banca.it', trackFile: true, minSessionSec: '5' },
  );
});

test('readPrivacyForm: lists one per line, normalized, and the minimum length', () => {
  assert.deepEqual(
    readPrivacyForm({
      blacklist: 'https://www.Site-B.test/x\n\n',
      domainOnly: 'banca.it, salute.it',
      trackFile: true,
      minSessionSec: ' 10 ',
    }),
    { settings: { blacklist: ['site-b.test'], domainOnly: ['banca.it', 'salute.it'], trackFile: true, minSessionSec: 10 } },
  );
  assert.equal(readPrivacyForm({ blacklist: '', domainOnly: '', trackFile: false, minSessionSec: '0' }).settings.minSessionSec, 0);
});

test('readPrivacyForm refuses an entry that is not a domain and an invalid minimum length', () => {
  assert.equal(readPrivacyForm({ blacklist: 'site-b.test\na_b', minSessionSec: '3' }).error, 'Lista nera: non è un dominio: a_b.');
  assert.equal(
    readPrivacyForm({ domainOnly: 'a_b c_d', minSessionSec: '3' }).error,
    'Lista "solo dominio": non sono domini: a_b, c_d.',
  );
  for (const bad of ['', '-1', '2.5', 'tre', '601']) {
    assert.equal(
      readPrivacyForm({ blacklist: '', domainOnly: '', minSessionSec: bad }).error,
      'La durata minima deve essere un numero intero di secondi da 0 a 600.',
      bad,
    );
  }
});

test('pauseUntilForChoice gives the end of each pause, null for one without an end', () => {
  const at = new Date(2026, 10, 30, 16, 10).getTime();
  assert.equal(pauseUntilForChoice('30m', at), new Date(2026, 10, 30, 16, 40).getTime());
  assert.equal(pauseUntilForChoice('1h', at), new Date(2026, 10, 30, 17, 10).getTime());
  assert.equal(pauseUntilForChoice('2h', at), new Date(2026, 10, 30, 18, 10).getTime());
  assert.equal(pauseUntilForChoice('4h', at), new Date(2026, 10, 30, 20, 10).getTime());
  assert.equal(pauseUntilForChoice('tomorrow', at), new Date(2026, 11, 1).getTime());
  assert.equal(pauseUntilForChoice('manual', at), null);
  assert.throws(() => pauseUntilForChoice('forever', at), TypeError);
  assert.deepEqual(
    PAUSE_CHOICES.map((choice) => choice.value),
    ['30m', '1h', '2h', '4h', 'tomorrow', 'manual'],
  );
  for (const { value } of PAUSE_CHOICES) assert.doesNotThrow(() => pauseUntilForChoice(value, at));
});

test('the retention select reads and writes the stored months, "Sempre" by default', () => {
  assert.deepEqual(RETENTION_OPTIONS, [
    { value: 'sempre', label: 'Sempre' },
    { value: '1', label: '1 mese' },
    { value: '3', label: '3 mesi' },
    { value: '6', label: '6 mesi' },
    { value: '12', label: '12 mesi' },
    { value: '24', label: '24 mesi' },
  ]);
  assert.equal(retentionFormValue(undefined), 'sempre');
  assert.equal(retentionFormValue(null), 'sempre');
  assert.equal(retentionFormValue(3), '3');
  assert.equal(readRetentionForm('sempre'), null);
  assert.equal(readRetentionForm('1'), 1);
  assert.equal(readRetentionForm('12'), 12);
  assert.equal(readRetentionForm('5'), null);
});

test('retention texts name the first day kept; "Sempre" asks nothing', () => {
  assert.equal(formatDay('2026-10-03'), '3/10/2026');
  assert.equal(retentionText(null, NOW), 'Le sessioni vengono conservate per sempre.');
  assert.equal(
    retentionText(1, NOW),
    'Vengono conservate le sessioni dal 30/10/2026 in poi; i riepiloghi e i diari restano tutti.',
  );
  assert.equal(retentionConfirmText(null, NOW), null);
  assert.match(retentionConfirmText(1, NOW), /^Le sessioni dei giorni prima del 30\/10\/2026 verranno cancellate adesso/);
  assert.match(retentionConfirmText(3, NOW), /prima del 30\/8\/2026 .*I riepiloghi e i diari restano\. Continuare\?$/);
  assert.equal(retentionDoneText(null, 0), 'Impostazioni salvate.');
  assert.equal(retentionDoneText(1, 0), 'Impostazioni salvate. Nessuna sessione da cancellare.');
  assert.equal(retentionDoneText(1, 1), 'Impostazioni salvate. Cancellata 1 sessione più vecchia.');
  assert.equal(retentionDoneText(6, 12), 'Impostazioni salvate. Cancellate 12 sessioni più vecchie.');
});

test('readDeletion reads a day, a range in either order and everything, and refuses a missing day', () => {
  assert.deepEqual(readDeletion('day', { day: '2026-11-28' }), { from: '2026-11-28', to: '2026-11-28' });
  assert.deepEqual(readDeletion('range', { from: '2026-11-01', to: '2026-11-15' }), { from: '2026-11-01', to: '2026-11-15' });
  assert.deepEqual(readDeletion('range', { from: '2026-11-15', to: '2026-11-01' }), { from: '2026-11-01', to: '2026-11-15' });
  assert.deepEqual(readDeletion('all', {}), { all: true });
  assert.equal(readDeletion('day', { day: '' }).error, 'Scegli il giorno da cancellare.');
  assert.equal(readDeletion('day', { day: '2026-02-30' }).error, 'Scegli il giorno da cancellare.');
  assert.equal(
    readDeletion('range', { from: '2026-11-01', to: '' }).error,
    "Scegli l'inizio e la fine dell'intervallo da cancellare.",
  );
  assert.throws(() => readDeletion('week', {}), TypeError);
});

test('the confirmation and outcome texts of a deletion say what goes and what stays', () => {
  assert.equal(
    deletionConfirmText({ from: '2026-11-28', to: '2026-11-28' }),
    "Cancellare le sessioni e i diari del 28/11/2026? I riepiloghi di quei giorni verranno ricalcolati. L'operazione non si può annullare.",
  );
  assert.match(deletionConfirmText({ from: '2026-11-01', to: '2026-11-15' }), /^Cancellare le sessioni e i diari dal 1\/11\/2026 al 15\/11\/2026\?/);
  assert.match(deletionConfirmText({ all: true }), /^Cancellare tutti i dati registrati\?.*regole, categorie e impostazioni restano/);
  const day = { from: '2026-11-28', to: '2026-11-28' };
  assert.equal(deletionDoneText(day, 0), 'Nessuna sessione in quei giorni.');
  assert.equal(deletionDoneText(day, 1), 'Cancellata 1 sessione.');
  assert.equal(deletionDoneText(day, 4), 'Cancellate 4 sessioni.');
  assert.equal(deletionDoneText({ all: true }, 4), 'Tutti i dati registrati sono stati cancellati (4 sessioni).');
});
