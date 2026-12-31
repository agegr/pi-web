// Writes the licenses of the packages compiled into the Windows driver, whose copies must carry them.
//
//   node windows/licenses.mjs <upstream's driver-windows> <the file to write>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [cwd, out] = process.argv.slice(2);
const args = ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"];
const { packages } = JSON.parse(execFileSync("cargo", args, { cwd, encoding: "utf8", maxBuffer: 2 ** 28 }));
/** The packages of each text: many share one. */
const texts = new Map();
// The driver itself has no source: its license is the extension's own LICENSE.
for (const { name, version, source, license, manifest_path } of packages.filter((one) => one.source)) {
  const folder = dirname(manifest_path);
  const files = readdirSync(folder).filter((file) => /^(licen[cs]e|copying)/i.test(file));
  const file = files.find((one) => /mit/i.test(one)) ?? files[0];
  assert.ok(file, `${name} ${version} from ${source} has no license file (${license})`);
  const text = readFileSync(join(folder, file), "utf8").replaceAll("\r\n", "\n").trim();
  texts.set(text, [...(texts.get(text) ?? []), `${name} ${version} (${license})`]);
}
assert.ok(texts.size > 0, "no packages");
const parts = [...texts].map(([text, names]) => `${names.join("\n")}\n\n${text}`);
parts.push("The Rust standard library (MIT OR Apache-2.0)\n\nhttps://www.rust-lang.org/policies/licenses");
writeFileSync(out, `Compiled into computer-use-driver.exe:\n\n${parts.join(`\n\n${"-".repeat(80)}\n\n`)}\n`);
