import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

/** The `POST /api/cwd/validate` effect, from its start to its dependency list. */
function validateEffect() {
  const start = source.indexOf('fetch("/api/cwd/validate"');
  assert.notEqual(start, -1, "the cwd validate request is gone");
  const end = source.indexOf("}, [initialNavigation, router]);", start);
  assert.notEqual(end, -1, "the cwd validate effect's dependency list is gone");
  return source.slice(start, end);
}

test("a folder that failed to open stops being remembered (#1879)", () => {
  const effect = validateEffect();
  const catchStart = effect.indexOf(".catch((error: unknown) => {");
  assert.notEqual(catchStart, -1, "the failure branch is gone");
  const failure = effect.slice(catchStart);

  // Both pointers have to go, or the next reload asks the same question: the
  // address keeps naming the folder, or this tab restores it from memory.
  assert.match(failure, /clearTabOpenNewSession\(requestedCwd\)/);
  assert.match(failure, /const currentSearch = window\.location\.search;/);
  assert.match(failure, /withoutCwdParameter\(currentSearch\)/);
  assert.match(failure, /router\.replace\(/);

  // …and the screen still says why, once.
  assert.match(failure, /setInitialCwdError\(/);
  assert.match(failure, /setInitialCwdStatus\("error"\)/);
});

test("the failure screen offers a way out without the sidebar (#1879)", () => {
  const start = source.indexOf('initialCwdStatus === "error" ?');
  assert.notEqual(start, -1, "the failure screen is gone");
  const screen = source.slice(start, source.indexOf(") : showPlaceholder ?", start));

  assert.match(screen, /translate\("workspace\.startNewSession"\)/);
  assert.match(screen, /setInitialCwdStatus\("idle"\)/);
  assert.match(screen, /type="button"/);
});
