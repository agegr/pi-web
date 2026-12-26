import assert from "node:assert/strict";

// An API-key pane has a Save of its own, above the footer's for models.json. The routes are
// fixtures: no credential is written, and no provider is asked.
export async function checkProviderKey(page) {
  let configured = false;
  let reads = 0;
  const model = (id, name) => ({ id, name, ref: `acme/${id}`, enabled: true, contextWindow: 128000 });
  const fixtures = {
    "**/api/models-config": (route) => route.fulfill({ json: { providers: {} } }),
    "**/api/auth/providers": (route) => route.fulfill({ json: {
      oauthProviders: [],
      apiKeyProviders: [
        { id: "acme", displayName: "Acme", configured, ...(configured ? { source: "stored" } : {}), modelCount: 2 },
        { id: "envco", displayName: "Envco", configured: true, source: "environment", sourceLabel: "ENVCO_API_KEY", modelCount: 1 },
      ],
    } }),
    "**/api/auth/api-key/acme": (route) => {
      configured = route.request().method() === "POST";
      return route.fulfill({ json: { success: true } });
    },
    "**/api/models/enabled*": (route) => {
      reads += 1;
      return route.fulfill({ json: {
        allEnabled: true, patterns: null, stalePatterns: [], enabledTotal: 2, availableTotal: 2,
        scope: "global", settingsPath: "models-fixture/settings.json", editable: true,
        providers: configured
          ? [{ id: "acme", name: "Acme", kind: "builtin", enabledCount: 2, models: [model("fast", "Acme Fast"), model("deep", "Acme Deep")] }]
          : [],
      } });
    },
    "**/api/provider-usage/query": (route) => route.fulfill({ json: { providers: [] } }),
  };
  for (const [url, answer] of Object.entries(fixtures)) await page.route(url, answer);
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  try {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await settings.getByRole("button", { name: "Models", exact: true }).click();
    await settings.getByRole("button", { name: "Add provider", exact: true }).click();
    await page.getByText("Acme", { exact: true }).click();
    const [ownSave, footerSave] = [settings.getByRole("button", { name: "Save", exact: true }).first(), settings.getByRole("button", { name: "Save", exact: true }).last()];
    // Not a password box: a password manager would take the pane for a login form.
    assert.equal(await settings.locator("input[type=password]").count(), 0);
    const key = settings.getByPlaceholder("sk-…", { exact: true });
    await key.fill("a-key");
    assert.equal(await key.evaluate((input) => getComputedStyle(input).webkitTextSecurity), "disc", "A typed key shows as dots");
    assert.equal(await ownSave.isEnabled(), true);
    assert.equal(await footerSave.isDisabled(), true, "The footer's Save has no part in a typed key, so it must not answer it with Saved");
    const before = reads;
    await ownSave.click();
    // The key is what gives the provider models to choose.
    await settings.getByText("Acme Deep", { exact: true }).waitFor();
    assert.ok(reads > before);
    await settings.getByRole("button", { name: "Delete", exact: true }).click();
    await settings.getByText("Acme Deep", { exact: true }).waitFor({ state: "detached" });
    // A key from the server's environment is not Pi Web's to remove: the pane names it instead (#2315).
    await settings.getByRole("button", { name: "Envco", exact: true }).click();
    await settings.getByText("environment variable ENVCO_API_KEY", { exact: true }).waitFor();
    assert.equal(await settings.getByRole("button", { name: "Delete", exact: true }).count(), 0);
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    console.log("PASS: a saved API key lists its models at once, and the footer's Save leaves it alone");
    console.log("PASS: a key from an environment variable is named, with no Delete");
  } finally {
    for (const url of Object.keys(fixtures)) await page.unroute(url);
  }
}
