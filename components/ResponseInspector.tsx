import { useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { parseFenceBlock } from "@/lib/markdown-blocks";
import { calculationExample, componentCatalog, responsePolicy } from "@/lib/response-policy";
import { builtInRegistry, responseExample, signature } from "@/lib/response-registry";
import { parseResponse, type ResponseTree } from "@/lib/response-runtime";
import { THEME_OPTIONS } from "@/lib/theme";
import { inspectResponses, ResponseHost, type ResponseInspection } from "./response-context";
import { ResponseWidget } from "./ResponseWidget";
import { responseOpenings } from "./ResponseFence";

// A plain-text inspector, never a second Markdown/HTML rendering surface.
// A pasted reply may include prose around more than one candidate fence.
export function inspectInput(source: string) {
  const normalized = source.replace(/\r\n?/g, "\n");
  if (normalized.trimStart().startsWith("{")) return [{ code: normalized, closed: true }];
  return responseOpenings(normalized).map(at => {
    const rest = normalized.slice(at);
    const marker = rest.match(/^(`+|~+)/)?.[0] ?? "";
    const end = [...rest.matchAll(/^ {0,3}(`{3,}|~{3,})[ \t]*$/gm)].find(m => m[1].startsWith(marker));
    const block = end ? rest.slice(0, end.index + end[0].length) : rest;
    return parseFenceBlock(block) ?? { code: block, closed: false };
  });
}

const initial = JSON.stringify(calculationExample, null, 2);
export function ResponseInspector({ session }: { session: string | null }) {
  const [snapshot, setSnapshot] = useState<ResponseInspection>();
  const { locale } = useI18n();
  return (
    <details className="response-inspector" onToggle={event => {
      setSnapshot(event.currentTarget.open ? inspectResponses(session) ?? { registry: builtInRegistry, messages: [], events: [] } : undefined);
    }}>
      <summary>{locale.startsWith("zh") ? "富响应调试" : "Rich responses"}</summary>
      {snapshot && <Playground snapshot={snapshot} refresh={() => setSnapshot(inspectResponses(session) ?? snapshot)} />}
    </details>
  );
}

function Playground({ snapshot, refresh }: { snapshot: ResponseInspection; refresh: () => void }) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith("zh");
  const { messages, registry } = snapshot;
  const [source, setSource] = useState(initial);
  const [theme, setTheme] = useState("auto");
  const [width, setWidth] = useState("100%");
  const [streaming, setStreaming] = useState(false);
  const [events, setEvents] = useState<string[]>([]);
  const [current, setCurrent] = useState<ResponseTree>();
  const candidates = useMemo(() => inspectInput(source), [source]);
  const [index, setIndex] = useState(0);
  const sample = candidates[index];
  function update(text: string, next = 0) {
    setSource(text);
    setIndex(next);
    setCurrent(undefined);
    setEvents([]);
  }
  let parsed: ResponseTree | undefined;
  let failure: string | undefined;
  if (sample?.closed) {
    try { parsed = parseResponse(sample.code, registry); }
    catch (error) { failure = error instanceof Error ? error.message : "Invalid data"; }
  }
  const preview = parsed && sample && !(streaming && !source.endsWith("\n") && source.trimEnd().endsWith("```"));
  const definition = parsed && registry.get(parsed.root.type);
  return (
    <div className="response-lab">
      <div className="response-lab-tools">
        <select aria-label="Component catalog" value="" onChange={event => {
          const entry = registry.get(event.target.value);
          update(JSON.stringify(entry ? responseExample(entry) : calculationExample, null, 2));
        }}>
          <option value="" disabled>{zh ? "组件示例" : "Examples"} ({registry.size})</option>
          <option value="example">{zh ? "费用估算" : "Cost estimate"}</option>
          {[...registry.keys()].map(name => <option key={name}>{name}</option>)}
        </select>
        <select aria-label="Assistant" value="" onChange={event => update(messages[Number(event.target.value)])}>
          <option disabled value="">Assistant ({messages.length})</option>
          {messages.map((text, i) => <option key={i} value={i}>{i + 1} · {text.slice(0, 40)}</option>)}
        </select>
        <button type="button" onClick={refresh}>{zh ? "刷新记录" : "Refresh snapshot"}</button>
      </div>
      <textarea aria-label="JSON / Markdown" spellCheck={false} rows={8} maxLength={100000} dir="ltr"
        value={source} onChange={event => update(event.target.value)} />
      <div className="response-lab-tools">
        {candidates.length > 1 && <select aria-label="pi-ui" value={index} onChange={event => update(source, Number(event.target.value))}>
          {candidates.map((_, i) => <option value={i} key={i}>pi-ui {i + 1}</option>)}
        </select>}
        <select aria-label="Theme" value={theme} onChange={event => setTheme(event.target.value)}>
          {THEME_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.id === "auto" ? t("i18n.default") : t(option.label)}</option>)}
        </select>
        <select aria-label="Width" value={width} onChange={event => setWidth(event.target.value)}>
          {["100%", "320px", "390px", "680px"].map(size => <option key={size}>{size}</option>)}
        </select>
        <label><input type="checkbox" checked={streaming} onChange={e => setStreaming(e.target.checked)} /> {zh ? "流式" : "Streaming"}</label>
      </div>
      <div className="response-lab-preview markdown-body" data-theme={theme === "auto" ? undefined : theme} style={{ width }}>
        {!sample ? <span>{t("i18n.noResults")}</span> : failure ? <span role="alert">{failure}</span> : !preview ? (
          streaming ? <span aria-busy="true">pi-ui …</span> : <pre>{sample.code}</pre>
        ) : (
          <ResponseHost.Provider value={{ registry, preview: true, inspect: (event, tree) => {
            setEvents(prev => [event, ...prev].slice(0, 32));
            if (tree) setCurrent(tree);
          } }}>
            <ResponseWidget code={sample.code} id={null} fallback={<pre>{sample.code}</pre>} />
          </ResponseHost.Provider>
        )}
      </div>
      <details><summary>{zh ? "组件树和状态" : "Tree and state"} {preview && "✓"}</summary><pre>{JSON.stringify(current ?? parsed, null, 2)}</pre></details>
      <details><summary>{zh ? "交互与错误" : "Events and errors"} ({events.length + snapshot.events.length})</summary><pre>{[...events, ...snapshot.events.slice().reverse()].join("\n")}</pre></details>
      {definition && <details><summary>{signature(definition)}</summary><pre>{JSON.stringify(definition, null, 2)}</pre></details>}
      <details><summary>{zh ? "表达策略和组件目录" : "Policy and catalog"}</summary><pre>{responsePolicy + "\n\n" + componentCatalog(registry)}</pre></details>
    </div>
  );
}
