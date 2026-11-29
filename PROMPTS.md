# PROMPTS.md — what each session is told

`phasekit run <task>` (and `phasekit auto`, which walks `autoSequence` in `phasekit.json`)
sends the `## task` block below with `{{TASK}}` replaced by the target (`M2.3`) and
`{{SECTION}}` by that task's section of `PLAN.md`. Nothing else in this file reaches the
agent, so each block stands on its own.

Every block opens with a verification of the target before it. An unattended run can end
early, leave a task half-committed, or tick a box it did not earn; the check is the only
thing between "M3 built on M2" and "M3 built on what M2 was supposed to have done". When a
check fails the instruction is always the same: stop and report.

---

## task — any single task

```
Read AGENT-RULES.md. Then read PLAN.md sections 1 ("How this plan is executed") and 2
("Invariants") only: they hold the conventions and the invariants every task must keep.
Do not read the rest of PLAN.md: grep it for the one line you need (the ledger row, a
neighbouring task) instead. The task names the section of docs/spec-it.md it implements
(Italian); read that section, not the whole spec.

The task itself is quoted at the end of this prompt.

CHECK FIRST: the working tree is clean, and the target immediately before {{TASK}}
in the autoSequence of phasekit.json (or, if it is not there, in the ledger) is both
ticked and backed by a commit in git log. Report each; if any fails, STOP and tell me.
Do NOT run the full gates for this check: the previous target was merged only after
phasekit ran every one of them. If you later find something red that your change cannot
explain, fix it in this task's commit and say so in the report.

THEN: execute task {{TASK}} and nothing else. Respect every invariant in PLAN.md
section 2: they are what the task is most likely to break. Do not build anything a later
task describes.

NEVER end your turn waiting on something. This runs unattended: there is no next
turn. No notification will reach you, no monitor will fire, nothing will wake you
up — ending the turn ends the process, and takes every background task you started
down with it. So run the gates and the test suites in the FOREGROUND and let the
call block, however long it takes. If you do start something in the background, poll
it to completion inside the same turn. A task whose last words are "I'll report the
result when the run completes" is a task that ends with its work uncommitted.

TIME MATTERS: the full gates are the slowest thing you run, and phasekit runs all of
them again before it merges. So while you work, run only the tests your change
touches (node --test tests/<file>.test.js, npx playwright test tests/e2e/<file>.spec.js).
Run the full gates exactly ONCE, just before the commit:
  npm test
  npx playwright test
Green: commit, and do not run them again to make sure. Red: fix it, rerun only the
failing part until it passes, then the full gates once more.

One commit. Gates green before it. README.md and MANUAL-CHECKS.md updated in the same
commit when the task says so or the change invalidates them. Tick the ledger row of
{{TASK}} in PLAN.md section 12 in that same commit. Then stop.

Keep the context small as you work: read the part of a file you need rather than
the whole file, pipe long command output through `tail`, and never read a lock file
or anything under lib/ or node_modules/.

CONTEXT: your conversation is compacted when it grows large, and a compaction keeps
large files only as a path. So keep your working memory on disk, in
.phasekit/notes/phase-{{TASK}}.md (git-ignored): the goal, the files and functions you
must change (path:line and signature), what is done, what is next. Create it after
your first reads and keep it current every few reads. After a compaction or a resume,
phasekit shows you that file: trust it and do not re-read what you already studied.
Write code early, one piece at a time, each with its own tests.

--- the task, quoted from PLAN.md ---

{{SECTION}}
```

---

## resume

Use when you do not remember where a run stopped. `phasekit continue <target>` resumes the
pinned conversation instead; this one starts fresh and works out the truth from the repo.

```
Read AGENT-RULES.md and PLAN.md sections 1, 2 and 12. Look at the progress ledger, run
the gates (npm test, then npx playwright test), and check whether the last ticked task is
actually reflected in the code: a ticked box with no matching commit means a session
ended early, and uncommitted edits in `git status` mean one ended mid-task. Then tell me
which task is genuinely next and what it involves. Change nothing.
```

---

## audit

```
Read AGENT-RULES.md and PLAN.md, then check the documentation (README.md,
MANUAL-CHECKS.md, PLAN.md) against the code. Report what is stale, what is untrue, and
any invariant in PLAN.md section 2 with no test covering it. Cross-check the ledger
against the git log: every ticked task should have a commit behind it. Change nothing.
```
