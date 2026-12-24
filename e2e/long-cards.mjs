import { checkFoldsFromAnywhere } from "./fold-in-place.mjs";

const lines = (text) => Array.from({ length: 100 }, (_, i) => `${text} ${i}`).join("\n");

/** A session whose compaction, custom message and `write` call are each taller than the transcript. */
export function longCardsEntries(timestamp) {
  // The model e2e/run.mjs configures: a session whose model is gone opens with a notice over these headers.
  const model = { provider: "e2e", model: "e2e-model", api: "openai-completions" };
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const entries = [
    { type: "message", id: "start", message: { role: "user", content: "E2E long cards" } },
    { type: "compaction", id: "compact", summary: lines("- E2E summary point"), firstKeptEntryId: "start", tokensBefore: 100 },
    { type: "custom_message", id: "report", customType: "e2e-report", content: lines("- E2E report line"), display: true },
    { type: "message", id: "ask", message: { role: "user", content: "E2E write it" } },
    { type: "message", id: "write", message: { role: "assistant", ...model, usage, stopReason: "toolUse", content: [
      { type: "toolCall", id: "w1", name: "write", arguments: { path: "e2e-long.txt", content: lines("E2E written line") } },
    ] } },
    { type: "message", id: "wrote", message: { role: "toolResult", toolCallId: "w1", toolName: "write", isError: false, content: [{ type: "text", text: "E2E wrote it" }] } },
    { type: "message", id: "done", message: { role: "assistant", ...model, usage, stopReason: "stop", content: [
      { type: "text", text: "E2E long cards answer.\n\n".repeat(60) },
    ] } },
  ];
  return entries.map((entry, index) => ({ ...entry, parentId: entries[index - 1]?.id ?? null, timestamp }));
}

/** Each open card's header stays in reach over its body, and folding leaves it in place. */
export async function checkLongCards(page, { url }) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByText("E2E long cards answer.").first().waitFor();
  const block = "[data-transcript-card]";
  const report = page.getByRole("button", { name: /^e2e-report/ });
  await checkFoldsFromAnywhere(page, report, { block, what: "a long custom message", inDetails: false });
  const compaction = page.getByRole("button", { name: /^Conversation compacted/ });
  await compaction.click();
  await checkFoldsFromAnywhere(page, compaction, { block, what: "a long compaction summary", inDetails: false });
  await page.getByRole("button", { name: /^Process details/ }).click();
  const write = page.getByRole("button", { name: /^write/ });
  await write.click();
  await checkFoldsFromAnywhere(page, write, { block, what: "a long tool card" });
}
