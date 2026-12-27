import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { parseResponse, dispatchResponse, responseUrl } = await jiti.import("./response-runtime.ts");
const { splitMarkdownBlocks, parseFenceBlock } = await jiti.import("./markdown-blocks.ts");

const evaluation = JSON.parse(readFileSync(new URL("../examples/rich-responses/evaluation.json", import.meta.url), "utf8"));
const byId = new Map(evaluation.map((entry) => [entry.id, entry]));

const SCENARIO_ORDER = [
  "concept",
  "daily",
  "long-technical-article",
  "architecture-flow",
  "harness-comparison",
  "numeric-trend",
  "cost-simulation",
  "explorer-filter-sort",
  "timeline",
  "multi-image-gallery",
  "missing-data",
  "invalid-component",
  "streaming-interruption",
  "history-restore",
  "cross-provider",
];

const NO_WIDGET_IDS = new Set([
  "concept",
  "daily",
  "long-technical-article",
  "architecture-flow",
  "harness-comparison",
  "missing-data",
]);

const FAILURE_IDS = new Set(["invalid-component", "streaming-interruption"]);

function fencesOf(answer) {
  const lines = answer.split("\n");
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^(`{3,}|~{3,})[ \t]*([^`\s]*)[ \t]*$/);
    if (!open) continue;
    const marker = open[1][0];
    const size = open[1].length;
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const end = lines[j].match(/^(`{3,}|~{3,})[ \t]*$/);
      if (end && end[1][0] === marker && end[1].length >= size) {
        close = j;
        break;
      }
    }
    const block = lines.slice(i, close === -1 ? lines.length : close + 1).join("\n");
    const fence = parseFenceBlock(block);
    if (fence) found.push(fence);
    if (close === -1) break;
    i = close;
  }
  return found;
}

function piUiFences(answer) {
  return fencesOf(answer).filter((fence) => fence.lang === "pi-ui");
}

function flattenNodes(node) {
  return [node, ...node.children.flatMap(flattenNodes)];
}

test("evaluation file has 15 ordered scenarios with the required fields", () => {
  assert.ok(Array.isArray(evaluation));
  assert.equal(evaluation.length, 15);
  assert.deepEqual(evaluation.map((entry) => entry.id), SCENARIO_ORDER);
  for (const entry of evaluation) {
    assert.deepEqual(Object.keys(entry).sort(), ["answer", "checks", "expect", "hardFailures", "id", "question"]);
    for (const field of ["id", "question", "answer", "expect"]) {
      assert.equal(typeof entry[field], "string", `${entry.id}.${field}`);
      assert.ok(entry[field].trim().length > 0, `${entry.id}.${field}`);
    }
    assert.match(entry.question, /[\u4e00-\u9fff]/, `${entry.id} question is Chinese`);
    assert.match(entry.answer, /[\u4e00-\u9fff]/, `${entry.id} answer is Chinese`);
    for (const field of ["checks", "hardFailures"]) {
      assert.ok(Array.isArray(entry[field]) && entry[field].length > 0, `${entry.id}.${field}`);
      for (const item of entry[field]) {
        assert.equal(typeof item, "string", `${entry.id}.${field}`);
        assert.ok(item.trim().length > 0, `${entry.id}.${field}`);
      }
    }
  }
});

for (const entry of evaluation) {
  test(`scenario ${entry.id}: ${entry.expect}`, () => {
    const piUi = piUiFences(entry.answer);
    const allFences = fencesOf(entry.answer);

    if (NO_WIDGET_IDS.has(entry.id)) {
      assert.equal(piUi.length, 0, `${entry.id} must not include a pi-ui fence`);
      return;
    }

    assert.ok(piUi.length >= 1, `${entry.id} must include a real pi-ui fence`);
    for (const fence of allFences) {
      if (fence.lang !== "mermaid") continue;
      assert.equal(fence.closed, true, `${entry.id} mermaid fence closes`);
      assert.ok(fence.code.trim().length > 0, `${entry.id} mermaid content`);
    }

    if (entry.id === "invalid-component") {
      assert.equal(piUi.length, 1);
      const [fence] = piUi;
      assert.equal(fence.closed, true);
      const payload = JSON.parse(fence.code);
      assert.equal(payload.version, 1);
      assert.equal(payload.type, "holo-dashboard");
      assert.throws(() => parseResponse(fence.code), /Unknown component/);
      assert.ok(entry.answer.includes(fence.code), "original invalid source stays in answer");
      return;
    }

    if (entry.id === "streaming-interruption") {
      assert.equal(piUi.length, 1);
      const [fence] = piUi;
      assert.equal(fence.closed, false);
      assert.ok(entry.answer.startsWith("主要成本来自输出 token 单价。"), "partial prose precedes fence");
      assert.throws(() => JSON.parse(fence.code), SyntaxError);
      assert.throws(() => parseResponse(fence.code));
      return;
    }

    for (const fence of piUi) {
      assert.equal(fence.closed, true, `${entry.id} pi-ui fence must be closed`);
      const payload = JSON.parse(fence.code);
      assert.equal(payload.version, 1);
      const tree = parseResponse(fence.code);
      assert.ok(tree.root.type, `${entry.id} parses to a root node`);
    }
  });
}

test("five requested demonstration samples are present and substantial", () => {
  const longArticle = byId.get("long-technical-article");
  assert.ok(longArticle.answer.length > 500);
  assert.ok(fencesOf(longArticle.answer).some((fence) => fence.lang === "mermaid" && fence.closed));
  assert.doesNotMatch(longArticle.answer, /```pi-ui/);

  const naturalChat = byId.get("daily");
  assert.equal(fencesOf(naturalChat.answer).length, 0);

  const comparison = byId.get("harness-comparison");
  const comparisonMermaid = fencesOf(comparison.answer).find((fence) => fence.lang === "mermaid");
  assert.ok(comparisonMermaid?.closed);
  assert.match(comparison.answer, /^\|(?:\s*:?-{3,}:?\s*\|)+/m);
  assert.match(comparison.answer, /^## 结论$/m);
  assert.match(comparison.answer, /不是性能实测排名/);

  const explorer = piUiFences(byId.get("explorer-filter-sort").answer)[0];
  assert.equal(parseResponse(explorer.code).root.type, "explorer");
  assert.equal(parseResponse(explorer.code).root.renderer, "explorer");

  const cost = piUiFences(byId.get("cost-simulation").answer)[0];
  const costTree = parseResponse(cost.code);
  assert.ok(flattenNodes(costTree.root).some((node) => node.type === "metric"));
  assert.ok(flattenNodes(costTree.root).some((node) => node.type === "chart"));
});

test("cost simulation has adjustable inputs and links metric and chart updates", () => {
  const entry = byId.get("cost-simulation");
  const [fence] = piUiFences(entry.answer);
  const source = fence.code;
  const initial = parseResponse(source);
  const initialNodes = new Map(flattenNodes(initial.root).map((node) => [node.id, node]));
  assert.equal(initialNodes.get("inputTokens").type, "number");
  assert.equal(initialNodes.get("outputTokens").type, "number");
  assert.equal(initialNodes.get("inputPrice").type, "slider");
  assert.equal(initialNodes.get("outputPrice").type, "slider");
  assert.equal(initialNodes.get("totalCost").props.value, 2);
  assert.deepEqual(initialNodes.get("costChart").props.series[0].values, [1, 1]);
  assert.equal(initial.derived.totalCost, 2);

  const changed = dispatchResponse(initial, { type: "change", id: "inputTokens", value: 4 }, source).tree;
  const changedNodes = new Map(flattenNodes(changed.root).map((node) => [node.id, node]));
  assert.equal(changed.state.inputTokens, 4);
  assert.equal(changedNodes.get("totalCost").props.value, 3);
  assert.deepEqual(changedNodes.get("costChart").props.series[0].values, [2, 1]);
  assert.equal(changed.derived.totalCost, 3);

  const priced = dispatchResponse(changed, { type: "change", id: "outputPrice", value: 3.5 }, source).tree;
  const pricedNodes = new Map(flattenNodes(priced.root).map((node) => [node.id, node]));
  assert.equal(pricedNodes.get("totalCost").props.value, 3.75);
  assert.deepEqual(pricedNodes.get("costChart").props.series[0].values, [2, 1.75]);

  assert.throws(() => dispatchResponse(initial, { type: "change", id: "inputTokens", value: -1 }, source));
  assert.throws(() => dispatchResponse(initial, { type: "change", id: "inputPrice", value: 99 }, source));
  assert.throws(() => dispatchResponse(initial, { type: "change", id: "totalCost", value: 1 }, source));

  const reset = dispatchResponse(priced, { type: "click", id: "reset" }, source);
  assert.equal(reset.reset, true);
  assert.equal(reset.tree.state.inputTokens, 2);
  assert.equal(reset.tree.derived.totalCost, 2);
});

test("numeric trend and history charts preserve supplied values", () => {
  const trend = piUiFences(byId.get("numeric-trend").answer)[0];
  const trendTree = parseResponse(trend.code);
  assert.equal(trendTree.root.type, "chart");
  assert.deepEqual(trendTree.root.props.labels, ["1月", "2月", "3月", "4月", "5月", "6月"]);
  assert.deepEqual(trendTree.root.props.series[0].values, [240, 220, 250, 210, 180, 160]);

  const history = piUiFences(byId.get("history-restore").answer)[0];
  const first = parseResponse(history.code);
  const second = parseResponse(history.code);
  assert.deepEqual(first, second);
  assert.equal(first.root.type, "chart");
  assert.deepEqual(first.root.props.series.map((row) => row.name), ["优化前", "优化后"]);
  assert.deepEqual(first.root.props.series[0].values, [18, 36, 24, 72, 10]);
  assert.deepEqual(first.root.props.series[1].values, [6, 19, 21, 48, 8]);
});

test("gallery uses the repository's real HTTPS screenshot resources", () => {
  const entry = byId.get("multi-image-gallery");
  const [fence] = piUiFences(entry.answer);
  const tree = parseResponse(fence.code);
  assert.equal(tree.root.type, "gallery");
  const items = tree.root.props.items;
  assert.equal(items.length, 2);
  const expected = [
    ["extension-widget-nano-context.png", "上下文使用情况小组件"],
    ["extension-widget-rpiv-todo.png", "任务清单小组件"],
  ];
  for (let i = 0; i < expected.length; i++) {
    const [file, alt] = expected[i];
    const url = "https://raw.githubusercontent.com/agegr/pi-web/7e668475b98810b91d8ef0e86b1136018d30f837/docs/screenshots/" + file;
    assert.equal(items[i].src, responseUrl(url));
    assert.equal(items[i].src, url);
    assert.equal(items[i].alt, alt);
    assert.ok(existsSync(new URL(`../docs/screenshots/${file}`, import.meta.url)), `${file} exists in repo`);
  }
});

test("missing data stays prose without invented visualization", () => {
  const entry = byId.get("missing-data");
  assert.equal(fencesOf(entry.answer).length, 0);
  assert.match(entry.answer, /拿不到/);
  assert.match(entry.answer, /退款订单数/);
  assert.match(entry.answer, /总订单数/);
});

test("streaming interruption keeps partial prose and never closes or parses its fence", () => {
  const entry = byId.get("streaming-interruption");
  const blocks = splitMarkdownBlocks(entry.answer);
  assert.ok(blocks.length >= 2);
  assert.ok(blocks[0].trim().length > 0 && !blocks[0].includes("```"));
  const [fence] = piUiFences(entry.answer);
  assert.equal(fence.closed, false);
  assert.throws(() => JSON.parse(fence.code));
  assert.throws(() => parseResponse(fence.code));
});

test("cross-provider answers keep the same source and chart under provider envelopes", () => {
  const entry = byId.get("cross-provider");
  assert.match(entry.answer, /^\[repo\]: https:\/\/github\.com\/agegr\/pi-web$/m);
  const trees = [];
  for (const provider of ["anthropic", "openai", "google"]) {
    const envelope = {
      role: "assistant",
      provider,
      model: "test-model",
      timestamp: 1000,
      content: [{ type: "text", text: entry.answer }],
    };
    assert.equal(envelope.content[0].text, entry.answer);
    const [fence] = piUiFences(envelope.content[0].text);
    assert.equal(fence.closed, true);
    trees.push(parseResponse(fence.code));
  }
  assert.deepEqual(trees[1], trees[0]);
  assert.deepEqual(trees[2], trees[0]);
  assert.deepEqual(trees[0].root.props.labels, ["无缓存", "短期缓存", "分层缓存"]);
  assert.deepEqual(trees[0].root.props.series[0].values, [0, 45, 80]);
});

test("all expected failure entries are declared and not treated as valid widgets", () => {
  const failures = evaluation.filter((entry) => FAILURE_IDS.has(entry.id));
  assert.equal(failures.length, 2);
  for (const entry of failures) {
    const [fence] = piUiFences(entry.answer);
    assert.ok(fence);
    if (entry.id === "invalid-component") {
      assert.equal(fence.closed, true);
      assert.throws(() => parseResponse(fence.code));
    } else {
      assert.equal(fence.closed, false);
      assert.throws(() => parseResponse(fence.code));
    }
  }
});
