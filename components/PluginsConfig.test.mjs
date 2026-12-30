import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { filteredPackagesKeptOn, packageLabels, packagesToSwitch, parsePluginSourceInput } = await jiti.import("./PluginsConfig.tsx");

test("a git package shows its name and keeps the source even when it ends in that name", () => {
  for (const source of ["git:github.com/team/calendar", "git:https://github.com/other/repo@v3"]) {
    assert.deepEqual(packageLabels({ source, packageName: "calendar" }), { title: "calendar", showSource: true });
  }
});

test("a package falls back to its source and only repeats it when it adds information", () => {
  const source = "git:github.com/team/missing";
  assert.deepEqual(packageLabels({ source }), { title: source, showSource: false });
  assert.deepEqual(packageLabels({ source, packageName: " " }), { title: source, showSource: false });
  assert.deepEqual(packageLabels({ source: "npm:@team/calendar", packageName: "@team/calendar" }), {
    title: "@team/calendar", showSource: false,
  });
  assert.deepEqual(packageLabels({ source: "npm:calendar@2", packageName: "calendar" }), {
    title: "calendar", showSource: true,
  });
});

const packages = [
  { source: "npm:global-on", scope: "global", disabled: false, filtered: false },
  { source: "npm:global-off", scope: "global", disabled: true, filtered: true },
  { source: "npm:project-on", scope: "project", disabled: false, filtered: false },
];

test("a pasted pi install command gives its source, and the project scope for -l", () => {
  const global = { source: "npm:pi-tools", local: false };
  const project = { source: "npm:pi-tools", local: true };
  assert.deepEqual(parsePluginSourceInput("npm:pi-tools"), global);
  assert.deepEqual(parsePluginSourceInput("$ pi install npm:pi-tools\n"), global);
  assert.deepEqual(parsePluginSourceInput("pi install -l npm:pi-tools"), project);
  assert.deepEqual(parsePluginSourceInput("pi install npm:pi-tools --local"), project);
  // Nothing pi install would take as one source: left as typed.
  for (const value of ["pi install -l", "pi install npm:a npm:b", "/plugins/my plugin"]) {
    assert.deepEqual(parsePluginSourceInput(value), { source: value, local: false });
  }
});

test("a quoted path, pasted alone or in a pi install command, gives the path without its quotes", () => {
  const windows = String.raw`C:\Users\me\My Plugins\pi-tools`;
  // Explorer's "Copy as path" puts the path in quotes.
  assert.deepEqual(parsePluginSourceInput(`"${windows}"`), { source: windows, local: false });
  assert.deepEqual(parsePluginSourceInput(`pi install "${windows}"`), { source: windows, local: false });
  assert.deepEqual(parsePluginSourceInput(`pi install -l "${windows}"`), { source: windows, local: true });
  assert.deepEqual(parsePluginSourceInput(String.raw`pi install C:\Users\me\pi-tools`), { source: String.raw`C:\Users\me\pi-tools`, local: false });
  assert.deepEqual(parsePluginSourceInput(`pi install -l "/Users/me/My Plugins/pi-tools"`), { source: "/Users/me/My Plugins/pi-tools", local: true });
  assert.deepEqual(parsePluginSourceInput(String.raw`pi install /Users/me/My\ Plugins/pi-tools`), { source: "/Users/me/My Plugins/pi-tools", local: false });
  assert.deepEqual(parsePluginSourceInput("$ pi install 'npm:@scope/pkg' --local"), { source: "npm:@scope/pkg", local: true });
  // A variable the browser cannot expand, or a quote never closed: left as typed.
  for (const value of ["pi install $HOME/pi-tools", `pi install "/Users/me/pi-tools`]) {
    assert.deepEqual(parsePluginSourceInput(value), { source: value, local: false });
  }
});

test("a group switch targets the packages that would change", () => {
  assert.deepEqual(packagesToSwitch(packages, true).map((pkg) => pkg.source), ["npm:global-off"]);
  assert.deepEqual(packagesToSwitch(packages, false).map((pkg) => pkg.source), ["npm:global-on", "npm:project-on"]);
  assert.deepEqual(packagesToSwitch(packages.filter((pkg) => !pkg.disabled), true), []);
});

test("switching a group off leaves an enabled filtered package on and says so", () => {
  // Disabling empties its resource lists, and nothing would bring the filters back.
  const withFiltered = [...packages, { source: "npm:filtered-on", scope: "global", disabled: false, filtered: true }];
  assert.deepEqual(packagesToSwitch(withFiltered, false).map((pkg) => pkg.source), ["npm:global-on", "npm:project-on"]);
  assert.deepEqual(filteredPackagesKeptOn(withFiltered).map((pkg) => pkg.source), ["npm:filtered-on"]);
});
