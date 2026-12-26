// The desktop apps' menu and alert text: <lang>.lproj/Localizable.strings,
// read by the macOS launcher (Foundation), the Windows one (its own parser, the
// same rules as parseStrings below) and the phone access page (parseStrings). Keys are what the
// launchers' L("key") / L.T("key") calls ask for; %@ marks each argument.
//
//   node packaging/locales/strings.mjs    checks every table, exits 1 on a problem

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const packaging = dirname(here);

const LINE = /^"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)";\s*$/;
const unescape = (text) => text.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c));

/** One `"key" = "value";` per line, as the launchers write and read them. */
export function parseStrings(text) {
  const table = {};
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    const match = LINE.exec(line);
    if (!match) throw new Error(`line ${index + 1}: not "key" = "value";`);
    table[unescape(match[1])] = unescape(match[2]);
  }
  return table;
}

/** Keys the apps ask for: L("key") in Swift and in the phone access page (T there escapes it), L.T("key") in C#. */
export function usedKeys(sources) {
  const keys = new Set();
  for (const source of sources) for (const match of source.matchAll(/\b(?:L|L\.T|T)\("([^"]+)"/g)) keys.add(match[1]);
  return [...keys].sort();
}

const holes = (text) => (text.match(/%@/g) || []).length;

/** Problems, one line each: a key missing or unused, or a translation with other %@ than English. */
export function checkTables(tables, used) {
  const problems = [];
  const en = tables.en;
  for (const [lang, table] of Object.entries(tables)) {
    const keys = Object.keys(table);
    for (const key of used) if (!keys.includes(key)) problems.push(`${lang}: missing ${key}`);
    for (const key of keys) {
      if (!used.includes(key)) problems.push(`${lang}: unused ${key}`);
      else if (en && key in en && holes(table[key]) !== holes(en[key])) problems.push(`${lang}: %@ differs in ${key}`);
    }
  }
  return problems;
}

export function readTables(dir = here) {
  const tables = {};
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".lproj")) continue;
    tables[entry.slice(0, -".lproj".length)] = parseStrings(readFileSync(join(dir, entry, "Localizable.strings"), "utf8"));
  }
  return tables;
}

export function readLauncherSources(root = packaging) {
  const sources = [];
  for (const [dir, extension] of [["macos/launcher", ".swift"], ["windows/launcher", ".cs"], ["phone-access", "page.mjs"]]) {
    for (const file of readdirSync(join(root, dir))) {
      if (file.endsWith(extension)) sources.push(readFileSync(join(root, dir, file), "utf8"));
    }
  }
  return sources;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkTables(readTables(), usedKeys(readLauncherSources()));
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
