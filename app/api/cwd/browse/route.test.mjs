import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../../../../", import.meta.url)) },
});

test("directory creation rejects malformed JSON and non-object bodies", async () => {
  const { POST } = await jiti.import("./route.ts");
  for (const body of ["", "{", "null", "[]", "false", '"folder"', "42"]) {
    const response = await POST(new Request("http://localhost/api/cwd/browse", {
      method: "POST",
      headers: {
        Host: "localhost",
        Origin: "http://localhost",
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "same-origin",
      },
      body,
    }));
    assert.equal(response.status, 400, body);
    assert.ok((await response.json()).error);
  }
});
