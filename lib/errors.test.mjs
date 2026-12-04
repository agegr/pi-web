import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { httpErrorStatus, refusal } = await jiti.import("./errors.ts");

test("a refusal answers with its own status, anything else with 500", () => {
  assert.equal(httpErrorStatus(refusal("Session not found", 404)), 404);
  assert.equal(httpErrorStatus(refusal("Cannot clone while the session is running", 409)), 409);
  // Read by field: a refusal thrown by another bundle's copy of the wrapper is a plain object here.
  assert.equal(httpErrorStatus({ message: "copied", status: 400 }), 400);
  assert.equal(httpErrorStatus(new Error("disk full")), 500);
  assert.equal(httpErrorStatus(undefined), 500);
  assert.equal(httpErrorStatus("text"), 500);
  // Only a client error's status is taken: an SDK error carrying an upstream status is a fault here.
  assert.equal(httpErrorStatus(Object.assign(new Error("upstream"), { status: 503 })), 500);
  assert.equal(httpErrorStatus(Object.assign(new Error("odd"), { status: "409" })), 500);
});
