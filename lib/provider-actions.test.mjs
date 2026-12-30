import assert from "node:assert/strict";
import test from "node:test";

import {
  collectProviderActions,
  parseProviderActionMessage,
  providerActionCommandName,
  providerActionPrompt,
  WEB_PROVIDER_ACTION_CHANNEL,
} from "./provider-actions.ts";

test("a provider action is read strictly and its command loses a leading slash", () => {
  assert.deepEqual(
    parseProviderActionMessage({ provider: "qwenwork", label: "  Settings  ", command: "  /qwenwork config  " }),
    { provider: "qwenwork", label: "Settings", command: "qwenwork config" },
  );
  assert.deepEqual(
    parseProviderActionMessage({ provider: "qwenwork", label: "Settings", command: "qwenwork config" }),
    { provider: "qwenwork", label: "Settings", command: "qwenwork config" },
  );
  for (const message of [
    null,
    "qwenwork",
    { provider: "", label: "Settings", command: "qwenwork config" },
    { provider: "qwenwork", label: "   ", command: "qwenwork config" },
    { provider: "qwenwork", label: "Settings", command: "/" },
    { provider: "qwenwork", label: "Settings", command: "qwen\nwork" },
    { provider: "qwenwork", label: "Set\ttings", command: "qwenwork config" },
    { provider: "qwenwork", label: "x".repeat(65), command: "qwenwork config" },
    { provider: "qwenwork", label: "Settings", command: "x".repeat(1025) },
  ]) {
    assert.equal(parseProviderActionMessage(message), null, JSON.stringify(message));
  }
});

test("the prompt and its command name come from the declared command line", () => {
  const action = { provider: "qwenwork", label: "Settings", command: "qwenwork config" };
  assert.equal(providerActionPrompt(action), "/qwenwork config");
  assert.equal(providerActionCommandName(action), "qwenwork");
});

test("one extension load keeps the last action per provider and drops malformed ones", () => {
  const handlers = new Map();
  const bus = {
    on(channel, handler) {
      handlers.set(channel, handler);
      return () => handlers.delete(channel);
    },
    emit(channel, data) {
      handlers.get(channel)?.(data);
    },
  };
  const actions = collectProviderActions(bus);
  bus.emit(WEB_PROVIDER_ACTION_CHANNEL, { provider: "qwenwork", label: "Old", command: "qwenwork old" });
  bus.emit(WEB_PROVIDER_ACTION_CHANNEL, { provider: "qwenwork", label: "", command: "ignored" });
  bus.emit(WEB_PROVIDER_ACTION_CHANNEL, { provider: "qwenwork", label: "设置", command: "qwenwork config" });
  bus.emit(WEB_PROVIDER_ACTION_CHANNEL, { provider: "other", label: "Other", command: "other settings" });
  assert.deepEqual([...actions.values()], [
    { provider: "qwenwork", label: "设置", command: "qwenwork config" },
    { provider: "other", label: "Other", command: "other settings" },
  ]);
});
