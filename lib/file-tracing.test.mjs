import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const { nodeFileTrace } = createRequire(import.meta.url)("next/dist/compiled/@vercel/nft");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir) {
  return readdirSync(path.join(root, dir), { recursive: true })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => path.join(root, dir, name));
}

/** The project files `next build` would trace from these sources, imports aside. */
async function traceProject(files, readSource) {
  const sources = new Set(files);
  const { fileList, reasons } = await nodeFileTrace(files, {
    base: root,
    processCwd: root,
    mixedModules: true,
    resolve: () => { throw new Error("imports are not followed"); },
    ignore: (name) => /^(node_modules|\.next|\.claude)([\\/]|$)/.test(name),
    readFile: (name) => sources.has(name)
      ? ts.transpileModule(readSource(name), {
        compilerOptions: { module: "esnext", target: "es2022", jsx: "react-jsx" },
        fileName: name,
      }).outputText
      : "",
  });
  // AGENTS.md stands for the whole project: no source names it.
  const parents = [...reasons.get("AGENTS.md")?.parents ?? []];
  return { wholeProject: fileList.has("AGENTS.md"), parents };
}

// A path the tracer reads as "any file of the project" puts all of it, agent worktrees
// under .claude/ included, in the trace of every route that imports the source: with
// enough worktrees `next build` ran out of heap.
test("no server source makes next build trace the whole project", async () => {
  const files = [...sourceFiles("lib"), ...sourceFiles("app"), "instrumentation.ts", "instrumentation-node.ts", "proxy.ts"]
    .map((name) => path.resolve(root, name));
  const { parents, wholeProject } = await traceProject(files, (name) => readFileSync(name, "utf8"));
  assert.deepEqual(parents, []);
  assert.equal(wholeProject, false);
});

test("the trace check sees a path that names the whole project", async () => {
  const file = path.join(root, "lib/worktree.ts");
  const { parents } = await traceProject([file], () =>
    'import { resolve } from "path"; export const base = (repo, suffix) => resolve(`${repo}${suffix}`);');
  assert.deepEqual(parents, [path.join("lib", "worktree.ts")]);
});
