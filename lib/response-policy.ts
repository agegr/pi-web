import { expressionGuide } from "./response-expressions";
import { type ResponseExtension } from "./response-extension";
import { responseRegistry } from "./response-runtime";
import { RESPONSE_LIMITS, signature, type Registry } from "./response-registry";

export const responsePolicy = `Answer the actual question in the user's language and requested format. Start with the finding. Simple questions and conversation need only natural prose. For depth, develop the reasoning in coherent paragraphs with evidence, assumptions, units and limitations. Use headings for real sections, lists for steps and bold for a key result. Avoid fragments and repeated summaries.
Choose the simplest sufficient form. Use prose for concepts, arguments or narrative, a Markdown table for comparisons on shared dimensions, existing Mermaid or self-contained SVG fences for flow, causality or spatial structure. Use a chart for meaningful quantities, a comparison for distinct trade-offs, a timeline for ordered events, a gallery for actual supplied images. Use controls only for useful exploration and actions only for a clear next step. Combine forms in reading order when each adds information. Omit a visual if removing it would cost nothing. Never wrap every paragraph in cards, repeat the dataset, decorate, invent values or guess URLs. Keep the answer intelligible in plain Markdown.`;

// The inspector uses the very same definitions (including full examples).
// Only send compact signatures and representative examples on the wire.
export function componentCatalog(registry: Registry): string {
  const { nodes, depth, bytes, children } = RESPONSE_LIMITS;
  const lines = [...registry.values()].map(item => signature(item) + (item.extension
    ? " " + item.description + " e.g. " + JSON.stringify(item.example) : ""));
  const chart = registry.get("chart");
  return `Pi Web renders complete pi-ui fences. Start with three backticks followed by pi-ui at column one between paragraphs, then strict JSON, then three backticks on their own line. No HTML, code, styles or additional keys. Invalid input stays code. Maximum ${bytes} UTF-16 units, ${nodes} nodes, depth ${depth}, ${children} children per parent.
Root {version:1,type,props,id?,state?,derived?,when?}. Children are {type,props,id?,when?} nodes without version. Optional ids unique. Props (? optional):
${lines.join("\n")}
title=plain string <=100. labels=2..24 unique strings <=48. series=1..4 {name,values:number[]} with one value per label, shared unit and scale. Series automatically switch. explorer adds local search and sort. events=[{date,title,detail?}], plans=[{title,detail}], images=[{src,alt}]. HTTPS only. All controls require bind naming a root state key. state={key:initial scalar}, derived={key:expression} in order. Bind booleans to checkbox/expand, strings to input or options (unique strings, tabs one child per option), numbers to slider/number. Use expressions in metric.value (number or string), progress.value or series values (numbers), boolean in when. Up to 24 combined keys including 12 derived. Use ASCII identifiers starting with a letter. Control ranges need min, max and positive step. Never request secrets. ${expressionGuide}
action={type:"set",key,value} or {type:"reset"} or {type:"copy"|"insert"|"ask",text} or {type:"link",url}. Use literal plain text. ask requires confirmation. No tool actions. Example structure only:
${chart ? JSON.stringify({ version: 1, type: chart.type, props: chart.example }) : ""}
${registry.has("number") && registry.has("metric") ? JSON.stringify(calculationExample) : ""}`;
}

export const calculationExample = {
  version: 1, type: "column", state: { qty: 5 }, derived: { cost: ["mul", { ref: "qty" }, 2] },
  props: { children: [
    { type: "number", props: { label: "Units", bind: "qty", min: 0, max: 100, step: 1 } },
    { type: "metric", props: { label: "Cost", unit: "USD", value: { ref: "cost" } } },
  ] },
};

export function buildResponsePrompt(extensions: readonly ResponseExtension[] = []): string {
  return [responsePolicy, componentCatalog(responseRegistry(extensions))].join("\n\n");
}
