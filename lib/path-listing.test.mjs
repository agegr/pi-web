import assert from "node:assert/strict";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { parseAtPath } = await jiti.import("./path-listing.ts");

const cwd = path.resolve("/home/me/project");

test("splits the typed prefix into the directory to list and the segment begun", () => {
  assert.deepEqual(parseAtPath(cwd, "~/Dev/ap"), {
    displayBase: "~/Dev/",
    directory: path.resolve(homedir(), "Dev"),
    namePrefix: "ap",
  });
  assert.deepEqual(parseAtPath(cwd, "../other/"), {
    displayBase: "../other/",
    directory: path.resolve("/home/me/other"),
    namePrefix: "",
  });
  assert.deepEqual(parseAtPath(cwd, "./src"), {
    displayBase: "./",
    directory: cwd,
    namePrefix: "src",
  });
  assert.deepEqual(parseAtPath(cwd, "/usr/lo"), {
    displayBase: "/usr/",
    directory: path.resolve("/usr"),
    namePrefix: "lo",
  });
});

test("names the home, current and parent directory themselves", () => {
  assert.deepEqual(parseAtPath(cwd, "~"), {
    displayBase: "~/",
    directory: homedir(),
    namePrefix: "",
  });
  assert.deepEqual(parseAtPath(cwd, "."), {
    displayBase: "./",
    directory: cwd,
    namePrefix: "",
  });
  assert.deepEqual(parseAtPath(cwd, ".."), {
    displayBase: "../",
    directory: path.resolve("/home/me"),
    namePrefix: "",
  });
});

test("splits a Windows path on its backslashes and keeps them as typed", () => {
  assert.deepEqual(
    { displayBase: parseAtPath(cwd, "C:\\Users\\da").displayBase, namePrefix: parseAtPath(cwd, "C:\\Users\\da").namePrefix },
    { displayBase: "C:\\Users\\", namePrefix: "da" },
  );
  assert.equal(parseAtPath(cwd, "C:/Users/da").displayBase, "C:/Users/");
});

test("a project path without a directory part is not a path listing", () => {
  assert.equal(parseAtPath(cwd, "src"), null);
  assert.equal(parseAtPath(cwd, "~someone"), null);
});
