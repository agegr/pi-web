import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

test("invalid rename bodies are rejected before looking up the session", async () => {
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
  const { PATCH } = await jiti.import("./route.ts");
  for (const body of ["", "{", "null", "[]", "false", "{}", '{"name":42}']) {
    const request = new Request("http://localhost/api/sessions/example", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body,
    });
    const response = await PATCH(request, { params: Promise.resolve({ id: "example" }) });
    assert.equal(response.status, 400, body);
    assert.ok((await response.json()).error);
  }
});
