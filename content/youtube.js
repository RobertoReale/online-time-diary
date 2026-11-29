// YouTube content script (spec B2). Task M2.1 writes it; until then it is intentionally
// empty. It exists already because Chrome refuses to load an extension whose manifest
// lists a content script file that is missing, and every end-to-end test from M0.2 on
// needs the extension loaded.
//
// Content scripts cannot be ES modules: no import or export here (PLAN.md invariant 5).
