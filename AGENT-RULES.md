# AGENT-RULES.md

Standing rules for any agent working in this repository. `PLAN.md` says what to do; this
file says how to behave while doing it. The project is "Diario Attività", a Manifest V3
Chrome extension that records time online locally; its full specification, in Italian, is
`docs/spec-it.md`.

## The gates

Identical to PLAN.md section 1 and to the `gates` array in `phasekit.json`. Both run from
the repository root.

```
npm test                 # exit 0, "# fail 0"
npx playwright test      # exit 0, 0 failed, 0 flaky
```

Run them before every commit, not once at the end. A Playwright test that passes only on a
retry is red: `retries` stays 0, and timing tolerances come from the spec (±2 s), not from
widening them until the test passes.

## Language

Code, identifiers, code comments, `README.md`, commit messages and your reports are in
**English**.

Two exceptions, both in **Italian**:

- **Strings a user of the extension sees** (dashboard, popup, debug page, badges, exported
  journal text). The plan quotes some verbatim, in quotation marks; copy those exactly.
  Write the others in plain Italian, with 24-hour times.
- **`MANUAL-CHECKS.md`**, written for the owner, who is not an experienced developer:
  numbered, simple steps, one section per milestone (`## M<n> — <titolo>`), each starting
  with how to reload the extension.

`docs/spec-it.md` is in Italian. Read it; do not translate it or edit it.

## Project rules

- **No dependency** beyond `dexie`, `chart.js` (vendored in `lib/`) and
  `@playwright/test`. The manifest permissions are `tabs`, `history`, `idle`, `storage`,
  `unlimitedStorage`, `alarms` and `nativeMessaging` (approved by the owner at task M10.1
  for the local archive: it starts a program on this PC and reaches no network), with host
  `https://www.youtube.com/*`. No new manifest permission, host permission, server, account
  or external service. If a task seems to need one, stop and report.
- **No network request** from the extension except the oEmbed lookup and
  `/feed/history` on `youtube.com`. Tests never reach the internet: every page they load
  is served from `tests/fixtures/` through `context.route`.
- **Never commit `tests/fixtures/private/`**, and never copy anything from it (titles,
  channels, URLs) into a commit message, a report, a fixture, the plan or the README.
- **Pure logic stays out of `chrome.*`**, so `node --test` can test it (PLAN.md section 1,
  "Project conventions").
- **Do not edit `db.version(1)`** after task M0.2: add a new version with an upgrade.
- **Do not edit files under `lib/`** by hand; they are vendored copies.

## Looking things up

The session has `WebSearch` and `WebFetch`. Use them when the repository cannot answer and
guessing would cost more than a search: a Chrome extension API or Playwright behaviour that
does not match the plan, an error you cannot explain from the code, a version question.
Prefer the official documentation (developer.chrome.com, playwright.dev, dexie.org,
chartjs.org) and cite the page in the report. Never fetch YouTube or Google Takeout pages
yourself: the YouTube structure comes from the fixtures and, at M6.5, from the owner's saved
page; the Takeout structure comes from the fixtures and, at M9.5, from the owner's export.

## Committing

- One task, one commit, Conventional Commit message (`feat(tracker): ...`,
  `test(e2e): ...`).
- The message says **why**, not what: the diff already says what.
- Documentation that the change invalidated is updated in the same commit, and the ledger
  row is ticked in that commit.
- Never commit local agent configuration (`CLAUDE.md`, `.claude/`), `.phasekit/`, editor
  config, browser profiles,
  `test-results/`, `playwright-report/` or anything in `tests/fixtures/private/`.

## Stopping

Stop and report, without improvising, when:

- a task's premise turns out to be false (a file it describes is missing or different, the
  behaviour it asks for already exists, a claim it makes about Chrome or YouTube is wrong
  and cannot be adapted within the task);
- a gate that was green before your change is red after it and you cannot see why;
- the change would break an invariant in PLAN.md section 2;
- you would need a dependency, permission or network request the plan does not name;
- task M6.5 finds no file at `tests/fixtures/private/feed-history-real.html`;
- task M9.5 finds no JSON file under `tests/fixtures/private/takeout/`.

Reporting a wrong plan is the most useful thing you can do. Quietly doing a different,
easier task is the least useful.

## Reporting

End every run with:

1. What you committed, one line per commit.
2. The exact gate results: numbers, not "all green" (`npm test`: N pass, 0 fail;
   `npx playwright test`: N passed).
3. Any difference you found between the spec and real Chrome or YouTube behaviour.
4. Anything you noticed and did not act on.
5. What is genuinely next.

## Verification honesty

Never report a check you did not run, and never describe an expected result as an
observed one. If a gate could not run, say so and say why. The whole method depends on the
ledger and the report being true; a single invented "green" propagates into every later
task.
