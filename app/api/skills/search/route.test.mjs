import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const mockDir = await mkdtemp(join(tmpdir(), "pi-web-skills-search-"));
const mockNpxPath = join(mockDir, "npx.mjs");
await writeFile(
  mockNpxPath,
  "export async function runNpx(args, opts) { return globalThis.__testRunNpx(args, opts); }\n",
);

after(async () => {
  delete globalThis.__testRunNpx;
  await rm(mockDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@/lib/npx": mockNpxPath, "@": process.cwd() }, interopDefault: true, moduleCache: false,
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
    return Object.fromEntries(results.map((r) => [r.package, r.installs]));
  } finally {
    globalThis.fetch = previousFetch;
  }
}

test("install counts pick their unit after rounding, so none reads 1000K", async () => {
  const installs = await installsFor([999, 1_000, 1_250, 999_949, 999_950, 999_999, 1_000_000, 1_250_000]);
  assert.deepEqual(installs, {
    "owner/repo@skill-0": "999 installs",
    "owner/repo@skill-1": "1K installs",
    "owner/repo@skill-2": "1.3K installs",
    "owner/repo@skill-3": "999.9K installs",
    "owner/repo@skill-4": "1M installs",
    "owner/repo@skill-5": "1M installs",
    "owner/repo@skill-6": "1M installs",
    "owner/repo@skill-7": "1.3M installs",
  });
});

test("API results sort by exact install count even when rounded labels match", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    skills: [
      { id: "owner/repo/skill-1151", name: "skill-1151", source: "owner/repo", installs: 1_151 },
      { id: "owner/repo/skill-1249", name: "skill-1249", source: "owner/repo", installs: 1_249 },
      { id: "owner/repo/skill-999950", name: "skill-999950", source: "owner/repo", installs: 999_950 },
      { id: "owner/repo/skill-1040000", name: "skill-1040000", source: "owner/repo", installs: 1_040_000 },
    ],
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const res = await POST(new Request("http://localhost/api/skills/search", {
      method: "POST",
      body: JSON.stringify({ query: "skill" }),
    }));
    const { results } = await res.json();
    assert.deepEqual(results, [
      { package: "owner/repo@skill-1040000", installs: "1M installs", url: "https://skills.sh/owner/repo/skill-1040000" },
      { package: "owner/repo@skill-999950", installs: "1M installs", url: "https://skills.sh/owner/repo/skill-999950" },
      { package: "owner/repo@skill-1249", installs: "1.2K installs", url: "https://skills.sh/owner/repo/skill-1249" },
      { package: "owner/repo@skill-1151", installs: "1.2K installs", url: "https://skills.sh/owner/repo/skill-1151" },
    ]);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("CLI fallback retains singular 1-install matches and ranks comma-formatted counts", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  globalThis.__testRunNpx = async (args) => {
    assert.deepEqual(args, ["skills", "find", "new-skill"]);
    return {
      stdout: [
        "\u001b[32mowner/repo@mid\u001b[0m  999 installs",
        "└ https://skills.sh/owner/repo/mid",
        "owner/repo@single  1 install",
        "└ https://skills.sh/owner/repo/single",
        "owner/repo@comma  1,234 installs",
        "└ https://skills.sh/owner/repo/comma",
      ].join("\n"),
      stderr: "",
    };
  };
  try {
    const res = await POST(new Request("http://localhost/api/skills/search", {
      method: "POST",
      body: JSON.stringify({ query: "new-skill" }),
    }));
    const { results } = await res.json();
    assert.deepEqual(results, [
      { package: "owner/repo@comma", installs: "1,234 installs", url: "https://skills.sh/owner/repo/comma" },
      { package: "owner/repo@mid", installs: "999 installs", url: "https://skills.sh/owner/repo/mid" },
      { package: "owner/repo@single", installs: "1 install", url: "https://skills.sh/owner/repo/single" },
    ]);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
