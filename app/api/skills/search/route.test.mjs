import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { POST } = await jiti.import("./route.ts");

async function installsFor(counts) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    skills: counts.map((installs, i) => ({ id: `owner/repo/skill-${i}`, name: `skill-${i}`, source: "owner/repo", installs })),
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const res = await POST(new Request("http://localhost/api/skills/search", {
      method: "POST",
      body: JSON.stringify({ query: "x" }),
    }));
    const { results } = await res.json();
    return {
      installs: Object.fromEntries(results.map((r) => [r.package, r.installs])),
      ids: Object.fromEntries(results.map((r) => [r.package, r.id])),
    };
  } finally {
    globalThis.fetch = previousFetch;
  }
}

test("install counts pick their unit after rounding, so none reads 1000K", async () => {
  const installs = await installsFor([999, 1_000, 1_250, 999_949, 999_950, 999_999, 1_000_000, 1_250_000]);
  assert.deepEqual(installs.installs, {
    "owner/repo@skill-0": "999 installs",
    "owner/repo@skill-1": "1K installs",
    "owner/repo@skill-2": "1.3K installs",
    "owner/repo@skill-3": "999.9K installs",
    "owner/repo@skill-4": "1M installs",
    "owner/repo@skill-5": "1M installs",
    "owner/repo@skill-6": "1M installs",
    "owner/repo@skill-7": "1.3M installs",
  });
  assert.deepEqual(installs.ids["owner/repo@skill-0"], "owner/repo/skill-0");
});
