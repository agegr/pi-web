import assert from "node:assert/strict";

export async function checkAgentProfileToggle(page) {
  const profiles = ["project", "global"].map((scope) => ({
    scope, name: "reviewer", displayName: "Reviewer", description: scope, enabled: true,
    systemPrompt: "Review the change.", tools: [], promptMode: "append", loadSkills: false,
    loadExtensions: false, codemode: "off", mcp: "off", inheritContext: false, runInBackground: false,
  }));
  const url = "**/api/subagents/profiles*";
  const delayed = Promise.withResolvers();
  let saved;
  const fixture = async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { profiles } });
    const body = request.postDataJSON();
    const profile = profiles.find((entry) => entry.scope === body.scope && entry.name === (body.profile?.name ?? body.name));
    if (!profile) return route.fulfill({ status: 404, json: { error: "Unknown fixture profile" } });
    if (request.method() === "PATCH") {
      await delayed.promise;
      profile.enabled = body.enabled;
    } else if (request.method() === "PUT") {
      saved = body;
      Object.assign(profile, body.profile);
    } else {
      return route.abort();
    }
    return route.fulfill({ json: { profile } });
  };
  await page.route(url, fixture);
  try {
    const sidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
    if (await sidebar.isVisible()) await sidebar.click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await settings.getByRole("button", { name: "Sub-agents", exact: true }).click();
    const row = (scope) => settings.locator(".config-sidebar-group")
      .filter({ has: page.getByText(scope, { exact: true }) }).getByRole("button", { name: /Reviewer/ });
    const toggle = settings.getByRole("switch", { name: /^(Enable|Disable) sub-agent$/ });
    const description = settings.getByRole("textbox", { name: "Description", exact: true });
    await row("project").click();
    const [patch] = await Promise.all([
      page.waitForRequest((request) => request.method() === "PATCH" && request.url().endsWith("/api/subagents/profiles")),
      toggle.click(),
    ]);
    assert.equal(patch.postDataJSON().scope, "project");
    assert.equal(patch.postDataJSON().name, "reviewer");
    await row("global").click();
    assert.equal(await description.inputValue(), "global");
    delayed.resolve();
    await row("project").locator(".config-status-dot.is-inactive").waitFor({ state: "attached" });
    assert.equal(await toggle.getAttribute("aria-checked"), "true", "the global profile stays enabled");
    await description.fill("Global edit");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await settings.getByRole("button", { name: "Saved", exact: true }).waitFor();
    assert.equal(saved.scope, "global");
    assert.equal(saved.profile.name, "reviewer");
    assert.equal(saved.profile.description, "Global edit");
    assert.equal(saved.profile.enabled, true);
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    console.log("PASS: toggling a project sub-agent leaves the same-named global draft alone");
  } finally {
    delayed.resolve();
    await page.unroute(url, fixture);
  }
}
