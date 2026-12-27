import type { ResponseExtension } from "./response-extension";

export const RESPONSE_LIMITS = {
  bytes: 8192, nodes: 48, depth: 6, children: 16, labels: 24, series: 4, options: 12,
  state: 24, derived: 12, expressionNodes: 64, expressionDepth: 8, extensions: 4,
} as const;

// These field rules drive both the parser and the catalog. A trailing ? marks
// an optional field. Each specialised rule is implemented in response-runtime.
export type Field = "title" | "text" | "url" | "number" | "scalar" | "bind" | "options" |
  "children" | "labels" | "series" | "events" | "plans" | "images" | "action" |
  "string" | "boolean" | readonly (string | number)[];
type Fields = Record<string, Field>;
export type Definition = {
  type: string;
  version: 1;
  renderer: "view" | "chart" | "explorer" | "button" | "template";
  description: string;
  fields: Fields;
  interactions: string[];
  actions: string[];
  use: string;
  avoid: string;
  example: Record<string, unknown>;
  fallback: string;
  limits: typeof RESPONSE_LIMITS;
  extension?: ResponseExtension;
};

const tone = ["default", "muted", "success", "warning", "danger"];
const layout: Fields = { "title?": "title", children: "children", "gap?": ["sm", "md", "lg"],
  "align?": ["start", "center", "end"], "width?": ["auto", "full"] };
const text: Fields = { text: "text", "tone?": tone, "size?": ["sm", "md", "lg"] };
const range: Fields = { label: "title", bind: "bind", min: "number", max: "number", step: "number" };
const choice: Fields = { label: "title", bind: "bind", options: "options" };
const toggle: Fields = { label: "title", bind: "bind" };
const chart: Fields = { title: "title", labels: "labels", series: "series" };
const exampleChart = { title: "Duration (s)", labels: ["Build", "Test"], series: [{ name: "Run", values: [18, 30] }] };
const group = (name: string) => ({ type: "text", props: { text: name } });
const children = [group("Build"), group("Test")];
const steps = { label: "Quantity", bind: "qty", min: 0, max: 100, step: 1 };
const choices = { label: "Plan", bind: "plan", options: ["Basic", "Pro"] };
const screenshots = "https://raw.githubusercontent.com/agegr/pi-web/7e668475b98810b91d8ef0e86b1136018d30f837/docs/screenshots/";
const photo = { src: screenshots + "extension-widget-nano-context.png", alt: "Context usage widget" };

function define(type: string, description: string, fields: Fields, example: Record<string, unknown>,
  avoid: string, interactions: string[] = [], renderer: Definition["renderer"] = "view"): Definition {
  return {
    type, version: 1, description, fields, example, renderer, interactions,
    use: description, avoid, limits: RESPONSE_LIMITS,
    actions: renderer === "button" ? ["set", "reset", "copy", "link", "insert", "ask"] : interactions,
    fallback: "Show the original code block",
  };
}

const builtins = [
  define("chart", "Compare measurements on a common scale", chart, exampleChart, "unrelated units", ["series"], "chart"),
  define("explorer", "Filter labels and sort measured values", chart, exampleChart, "single facts", ["filter", "sort", "series"], "explorer"),
  define("metric", "Emphasize a measured or computed result", { label: "title", value: "scalar", "unit?": "title", "tone?": tone }, { label: "Cost", value: 12, unit: "USD" }, "decorative numbers"),
  define("progress", "Show completion against a known target", { label: "title", value: "number", max: "number" }, { label: "Tests", value: 18, max: 20 }, "unknown totals"),
  define("comparison", "Contrast alternative trade-offs", { items: "plans" }, { items: [{ title: "Local", detail: "Offline" }, { title: "Hosted", detail: "Shared" }] }, "long matrices"),
  define("timeline", "Order milestones", { items: "events" }, { items: [{ date: "May", title: "Pilot" }, { date: "June", title: "Review" }] }, "unordered lists"),
  define("image", "Inspect a supplied image", { src: "url", alt: "title", "ratio?": ["square", "wide", "auto"] }, photo, "invented URLs", ["load"]),
  define("gallery", "Compare supplied visual objects", { items: "images" }, { items: [photo, { src: screenshots + "extension-widget-rpiv-todo.png", alt: "Task list widget" }] }, "decoration", ["load"]),
  define("box", "Group related content", layout, { children }, "extra wrappers"),
  define("column", "Stack related views", layout, { children }, "ordinary paragraphs"),
  define("row", "Align short related items", layout, { children }, "wide rows"),
  define("grid", "Arrange peer values", { ...layout, "columns?": [2,3,4] }, { columns: 2, children }, "dense dashboards"),
  define("card", "Unify a single structured item", layout, { title: "Run", children }, "wrapping all prose"),
  define("text", "Explain a view briefly", text, { text: "Measured at noon" }, "long articles"),
  define("heading", "Label a section", text, { text: "Usage" }, "repeating the title"),
  define("divider", "Separate distinct groups", {}, {}, "decoration"),
  define("icon", "Convey status", { name: ["check", "info", "clock", "warning"], label: "title" }, { name: "clock", label: "Pending" }, "ornament"),
  define("slider", "Explore a bounded number", range, steps, "unmeasured assumptions", ["change"]),
  define("number", "Edit a precise number", range, steps, "unbounded values", ["change"]),
  define("input", "Edit a short local string", toggle, { label: "Note", bind: "note" }, "secrets", ["change"]),
  define("checkbox", "Toggle a boolean", toggle, { label: "Include tax", bind: "tax" }, "inert options", ["change"]),
  define("radio", "Choose one visible option", choice, choices, "too many options", ["change"]),
  define("select", "Choose a named option", choice, choices, "single options", ["change"]),
  define("tabs", "Switch between peer views", { ...choice, children: "children" }, { ...choices, children }, "unrelated sections", ["change"]),
  define("expand", "Reveal supporting detail", { ...toggle, children: "children" }, { label: "Details", bind: "open", children }, "hiding the conclusion", ["change"]),
  define("button", "Offer an explicit action", { label: "title", action: "action" }, { label: "Reset", action: { type: "reset" } }, "implicit submission", ["click"], "button"),
];

export function createRegistry(extensions: readonly ResponseExtension[] = []) {
  const registry = new Map<string, Definition>();
  for (const item of builtins) {
    if (registry.has(item.type)) throw new Error("Duplicate renderer " + item.type);
    registry.set(item.type, item);
  }
  for (const extension of extensions) {
    if (registry.size >= builtins.length + RESPONSE_LIMITS.extensions) break;
    if (extension.version !== 1 || !extension.type.startsWith("ext.") ||
        extensions.filter(other => other.type === extension.type).length !== 1) continue;
    const item = define(extension.type, extension.description, extension.fields, extension.example, "unrelated data", [], "template");
    registry.set(item.type, { ...item, extension });
  }
  return registry;
}

/** Make each catalog entry runnable in isolation, including controls. */
export function responseExample(item: Definition) {
  const { bind, options, min } = item.example;
  const value = Array.isArray(options) ? options[0] : min ?? (item.type === "input" ? "Example" : false);
  return { version: 1, type: item.type, ...(typeof bind === "string" && { state: { [bind]: value } }), props: item.example };
}

export type Registry = ReadonlyMap<string, Definition>;
export const builtInRegistry: Registry = createRegistry();

export function signature(item: Definition): string {
  return item.type + "(" + Object.entries(item.fields).map(([name, rule]) =>
    name + ":" + (typeof rule === "string" ? rule : rule.join("|"))).join(",") + ")";
}
