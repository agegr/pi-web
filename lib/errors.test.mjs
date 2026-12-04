import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { httpErrorStatus, refusal } = await jiti.import("./errors.ts");

test("a refusal answers with its own status, anything else with 500", () => {
  assert.equal(httpErrorStatus(refusal("Session not found", 404)), 404);
  assert.equal(httpErrorStatus(refusal("Cannot clone while the session is running", 409)), 409);
  // Read by field: a refusal thrown by another bundle's copy of the wrapper is a plain object here.
  assert.equal(httpErrorStatus({ message: "copied", status: 400, refusal: true }), 400);
  // A status the server did not set is not its answer: a provider's 401 or 429 from the SDK,
  // which as the route's own 401 would read as the web password's.
  assert.equal(httpErrorStatus(Object.assign(new Error("Invalid API key"), { status: 401 })), 500);
  assert.equal(httpErrorStatus(Object.assign(new Error("Rate limited"), { status: 429 })), 500);
  assert.equal(httpErrorStatus({ message: "copied", status: 400 }), 500);
  assert.equal(httpErrorStatus({ message: "odd", status: 418, refusal: true }), 500);
  assert.equal(httpErrorStatus(new Error("disk full")), 500);
  assert.equal(httpErrorStatus(undefined), 500);
  assert.equal(httpErrorStatus("text"), 500);
  // Only a client error's status is taken: an SDK error carrying an upstream status is a fault here.
  assert.equal(httpErrorStatus(Object.assign(new Error("upstream"), { status: 503 })), 500);
  assert.equal(httpErrorStatus(Object.assign(new Error("odd"), { status: "409" })), 500);
});
