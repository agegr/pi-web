import { Component, Fragment, memo, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { copyText } from "@/lib/clipboard";
import { useI18n } from "@/hooks/useI18n";
import { dispatchResponse, parseResponse, type ResponseChange, type ResponseNode, type ResponseTree } from "@/lib/response-runtime";
import type { Values } from "@/lib/response-expressions";
import { ResponseHost } from "./response-context";
import { ResponseView } from "./ResponseViews";

interface ChartProps {
  title: string;
  labels: string[];
  series: { name: string; values: number[] }[];
}

type ChartState = { series: number; query: string; sort: number };
const defaultChart: ChartState = { series: 0, query: "", sort: 0 };

function Chart({ data, explore, view, change }: {
  data: ChartProps; explore: boolean; view: ChartState; change: (next: ChartState) => void;
}) {
  const { t } = useI18n();
  const { title, labels, series } = data;
  const selected = view.series;
  const rows = labels.map((name, i) => ({ name, i })).filter(row => row.name.toLowerCase().includes(view.query.toLowerCase()));
  if (view.sort) rows.sort((a, b) => view.sort * (series[selected].values[a.i] - series[selected].values[b.i]));
  // One scale across series. Divide before multiplying so tiny values work too.
  const values = series.flatMap((row) => row.values);
  const min = Math.min(0, ...values);
  const range = Math.max(0, ...values) - min || 1;
  const zero = -min / range * 100;
  return (
    <figure className="response-chart" dir="ltr">
      <figcaption>
        <strong dir="auto">{title}</strong>
        {series.length === 1 ? <span dir="auto">{series[0].name}</span> : (
          <div role="group" aria-label={title}>
            {series.map(({ name }, index) => (
              <button key={name} type="button" dir="auto" aria-pressed={selected === index} onClick={() => change({ ...view, series: index })}>{name}</button>
            ))}
          </div>
        )}
      </figcaption>
      {explore && (
        <div className="response-query">
          <input type="search" maxLength={48} aria-label={t("i18n.search")} placeholder={t("i18n.search")} value={view.query}
            onChange={event => change({ ...view, query: event.target.value.slice(0, 48) })} />
          <select aria-label={title} value={view.sort} onChange={event => change({ ...view, sort: Number(event.target.value) })}>
            <option value="0">{t("i18n.default")}</option>
            <option value="-1">9 → 1</option>
            <option value="1">1 → 9</option>
          </select>
        </div>
      )}
      <div className="response-chart-rows" aria-live="polite" aria-atomic="true">
        {rows.length === 0 && <span className="response-empty">{t("i18n.noResults")}</span>}
        {rows.map(({ name, i }) => {
          const value = series[selected].values[i];
          const width = Math.abs(value) / range * 100;
          return (
            <Fragment key={name}>
              <span dir="auto">{name}</span>
              <span className="response-chart-track" aria-hidden="true">
                <span style={{ left: `${value < 0 ? zero - width : zero}%`, width: `${width}%` }} />
                <i style={{ left: `${zero}%` }} />
              </span>
              {/* Reserve the widest number so the scale stays put when switching. */}
              <span className="response-chart-value">
                {series.map((row, index) => (
                  <span key={row.name} aria-hidden={selected !== index}>{row.values[i]}</span>
                ))}
              </span>
            </Fragment>
          );
        })}
      </div>
    </figure>
  );
}


type LocalState = { values: Values; charts: Map<string, ChartState> };

// Page memory only. Store user changes, not predictions, event handlers or
// network capabilities. All entries are revalidated on remount.
const recent = new Map<string, LocalState>();
function remember(identity: string | null, local: LocalState) {
  if (!identity) return;
  recent.delete(identity);
  recent.set(identity, local);
  if (recent.size > 32) recent.delete(recent.keys().next().value!);
}

class ResponseBoundary extends Component<{ children: ReactNode; fallback: ReactNode; onError?: (error: string) => void }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError?.("Render error: " + error.message.slice(0, 180)); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function Widget({ code, initial, identity }: { code: string; initial: ResponseTree; identity: string | null }) {
  const host = useContext(ResponseHost);
  const { t } = useI18n();
  const [local, setLocal] = useState<LocalState>(() => (identity && recent.get(identity)) || { values: initial.state, charts: new Map() });
  const tree = useMemo(() => local.values === initial.state ? initial : parseResponse(code, host.registry, local.values),
    [code, host.registry, initial, local.values]);
  const [error, setError] = useState(false);
  const [review, setReview] = useState<string>();
  const [copied, setCopied] = useState<string>();
  const sending = useRef(false);

  function commit(next: LocalState) {
    setError(false);
    setReview(undefined);
    setCopied(undefined);
    setLocal(next);
    remember(identity, next);
  }
  async function send(event: ResponseChange, confirmed = false) {
    try {
      const result = dispatchResponse(tree, event, code, host.registry);
      const target = result.client;
      if (!target) {
        const reset = result.reset;
        commit({ values: result.tree.state, charts: reset ? new Map() : local.charts });
        host.inspect?.(event.type + " " + event.id, result.tree);
        return;
      }
      host.inspect?.(target.type + " " + event.id, tree);
      if (host.preview) return;
      if (target.type === "copy") {
        await copyText(target.text);
        setCopied(event.id);
      } else if (target.type === "insert" && host.insert) host.insert(target.text);
      else if (target.type === "ask" && host.ask) {
        if (!confirmed) { setReview(event.id); return; }
        if (review !== event.id || sending.current) return;
        setReview(undefined);
        sending.current = true;
        try { await host.ask(target.text); }
        finally { sending.current = false; }
      }
    } catch (reason) {
      host.inspect?.("Rejected " + event.id + ": " + (reason instanceof Error ? reason.message : "invalid update"), tree);
      setError(true);
    }
  }

  function renderNode(node: ResponseNode): ReactNode {
    const { type, id, props, action } = node;
    if (!node.visible) return null;
    if (node.renderer === "template") return <Fragment key={id}>{renderNode(node.children[0])}</Fragment>;
    if (node.renderer === "chart" || node.renderer === "explorer") {
      const data = props as unknown as ChartProps;
      return <Chart key={id} data={data} explore={type === "explorer"} view={local.charts.get(id) ?? defaultChart} change={next => {
        if (!Number.isInteger(next.series) || !data.series[next.series] || ![-1, 0, 1].includes(next.sort) || next.query.length > 48) return;
        commit({ ...local, charts: new Map(local.charts).set(id, next) });
        host.inspect?.("Chart " + id + " series " + next.series + " sort " + next.sort + " query length " + next.query.length, tree);
      }} />;
    }
    if (action) {
      const label = String(props.label);
      if (action.type === "link") {
        return <span key={id} className="response-action"><a href={host.preview ? undefined : action.url} target="_blank" rel="noopener noreferrer"
          onClick={() => void send({ type: "click", id })}>{label} ↗ <bdi>{new URL(action.url).hostname}</bdi></a></span>;
      }
      const verb = action.type === "ask" ? t("chat.send") : action.type === "insert" ? t("sidebar.insertIntoChat")
        : action.type === "copy" ? t("i18n.copy") : "";
      const unavailable = !host.preview && ((action.type === "ask" && !host.ask) || (action.type === "insert" && !host.insert));
      return (
        <span className="response-action" key={id}>
          <button type="button" disabled={unavailable} onClick={() => void send({ type: "click", id })}>
            {copied === id ? t("i18n.copied") : <>{verb && verb !== label ? verb + " · " : ""}<bdi>{label}</bdi></>}
          </button>
          {action.type === "ask" && review === id && !unavailable && (
            <span className="response-review">
              <bdi>{action.text}</bdi>
              <button type="button" onClick={() => setReview(undefined)}>{t("chat.cancel")}</button>
              <button type="button" onClick={() => void send({ type: "click", id }, true)}>{t("chat.send")}</button>
            </span>
          )}
        </span>
      );
    }
    return <ResponseView key={id} type={type} props={props} value={node.value}
      onChange={value => void send({ type: "change", id, value })}>{node.children.map(renderNode)}</ResponseView>;
  }

  return <>{renderNode(tree.root)}{error && <span role="alert" className="response-error">{t("i18n.failed")}</span>}</>;
}

export const ResponseWidget = memo(function ResponseWidget({ code, id, fallback }: {
  code: string; id: string | null; fallback: ReactNode;
}) {
  const { registry, inspect, session } = useContext(ResponseHost);
  const initial = useMemo(() => {
    try { return parseResponse(code, registry); }
    catch { return null; }
  }, [code, registry]);
  if (!initial) return fallback;
  const identity = id === null ? null : JSON.stringify([session ?? "", id, code]);
  return (
    <ResponseBoundary key={identity ?? code} fallback={fallback} onError={inspect}>
      <Widget code={code} initial={initial} identity={identity} />
    </ResponseBoundary>
  );
});
