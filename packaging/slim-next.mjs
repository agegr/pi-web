// Takes out of the desktop apps' node_modules the parts of Next.js that only
// `next build` and `next dev` use (about 150 MB), shared by both build-app.sh
// and the Docker image, whose app is not a package in node_modules.
//
//   node packaging/slim-next.mjs <payload>/app/node_modules
//
// Each removal holds only while the bundled build and config do not need it,
// and each checks that here, at build time, rather than leaving a broken app.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// `next start` compiles a next.config.ts with @next/swc (90 MB), and downloads
// it from npm on first start when it is missing. Node's own type stripping is
// no way around that: Node refuses it for any file under node_modules
// (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), which is where the apps keep
// pi-web. A next.config.mjs needs neither, and Next looks for it before the .ts.
export async function writeNextConfigMjs(dir) {
  const source = join(dir, "next.config.ts");
  const target = join(dir, "next.config.mjs");
  // "strip" mode only blanks types out, so line numbers in errors still match
  // the .ts; syntax it cannot strip (an enum, say) throws here, at build time.
  writeFileSync(target, stripTypeScriptTypes(readFileSync(source, "utf8"), { mode: "strip" }));
  const config = (await import(pathToFileURL(target).href)).default;
  if (!config || typeof config !== "object") throw new Error(`${target} exports no config object`);
  rmSync(source);
  return config;
}

// The server output names each Next.js runtime it loads. With React's
// experimental channel (some `experimental` options turn it on) it names
// the -experimental builds instead.
export function usesExperimentalReact(serverDir) {
  const pattern = /next\/dist\/compiled\/[\w@./-]*experimental/;
  const stack = [serverDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (/\.(c|m)?js$/.test(entry.name) && pattern.test(readFileSync(path, "utf8"))) return true;
    }
  }
  return false;
}

function remove(paths) {
  for (const path of paths) rmSync(path, { recursive: true, force: true });
}

function matching(dir, test) {
  return existsSync(dir) ? readdirSync(dir).filter(test).map((name) => join(dir, name)) : [];
}

export async function slimNext(mods, app = join(mods, "@agegr/pi-web")) {
  const config = await writeNextConfigMjs(app);
  const compiled = join(mods, "next/dist/compiled");

  remove(matching(join(mods, "@next"), (name) => name.startsWith("swc-")));

  // With images.unoptimized, /_next/image answers 404 before it loads any
  // image library (NextNodeServer's image handler).
  if (config.images?.unoptimized) {
    remove([
      join(mods, "sharp"),
      join(mods, "@img"),
      ...matching(join(mods, "@next"), (name) => name.startsWith("safe-image-optimization")),
    ]);
  }

  // next start runs the .prod runtimes whatever NODE_ENV says: the server
  // output requires them by name.
  remove(matching(join(compiled, "next-server"), (name) => name.endsWith(".dev.js")));

  if (!usesExperimentalReact(join(app, ".next/server"))) {
    remove([
      ...matching(join(compiled, "next-server"), (name) => name.includes("experimental")),
      ...matching(compiled, (name) => name.endsWith("-experimental")),
    ]);
  }
}

// import.meta.main, not a comparison with process.argv[1]: that keeps a
// symlinked path (/tmp on macOS) that import.meta.url resolves, and the
// script would then exit 0 having removed nothing.
if (import.meta.main) {
  const mods = process.argv[2];
  if (!mods) {
    console.error("usage: node packaging/slim-next.mjs <node_modules>");
    process.exit(1);
  }
  await slimNext(resolve(mods));
}
