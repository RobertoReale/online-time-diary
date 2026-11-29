// Loads content/youtube.js into a fresh vm context, as a classic script, so node --test can
// call its top-level functions (PLAN.md section 1, "Project conventions"). The context
// holds only what the script may use from the browser: URL and URLSearchParams, plus
// whatever the test passes in `globals` (for example a fake `chrome`).
//
// Values created inside the context come from another realm: their prototypes are not
// this file's Object and Array, so compare them field by field or after a spread, not
// with assert.deepStrictEqual on the object itself.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const SCRIPT_PATH = join(fileURLToPath(new URL('../..', import.meta.url)), 'content', 'youtube.js');

/** Runs the content script in a new context and returns that context (its globals). */
export function loadContentScript(globals = {}) {
  const context = vm.createContext({ URL, URLSearchParams, ...globals });
  vm.runInContext(readFileSync(SCRIPT_PATH, 'utf8'), context, { filename: 'content/youtube.js' });
  return context;
}
