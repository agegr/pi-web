"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sliceText } from "@/lib/text-cut";

export interface ResponseViewProps {
  type: string;
  props: Record<string, unknown>;
  children: ReactNode[];
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}

type Tone = "default" | "muted" | "success" | "warning" | "danger";
type Size = "sm" | "md" | "lg";
type Gap = "sm" | "md" | "lg";
type Align = "start" | "center" | "end";
type Width = "auto" | "full";
type IconName = "check" | "info" | "clock" | "warning";
type Ratio = "square" | "wide" | "auto";

const TONES: readonly Tone[] = ["default", "muted", "success", "warning", "danger"];
const SIZES: readonly Size[] = ["sm", "md", "lg"];
const GAPS: readonly Gap[] = ["sm", "md", "lg"];
const ALIGNS: readonly Align[] = ["start", "center", "end"];
const WIDTHS: readonly Width[] = ["auto", "full"];
const ICON_NAMES: readonly IconName[] = ["check", "info", "clock", "warning"];
const RATIOS: readonly Ratio[] = ["square", "wide", "auto"];

export const RESPONSE_VIEW_TYPES = [
  "box", "row", "column", "grid", "card", "divider",
  "text", "heading", "icon", "metric", "progress", "timeline", "comparison",
  "image", "gallery",
  "checkbox", "slider", "number", "input", "radio", "select", "tabs", "expand",
] as const;

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberProp(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function childrenOf(children: ReactNode | ReactNode[] | undefined): ReactNode[] {
  if (Array.isArray(children)) return children;
  return children === undefined || children === null || typeof children === "boolean" ? [] : [children];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function useSyncedValue<T>(external: T | undefined, normalize: (value: T) => T, fallback: () => T) {
  const [local, setLocal] = useState<T>(() => fallback());
  // An external value is authoritative: if the host rejects an update, the
  // view immediately keeps showing the external value instead of a local one.
  const value = external === undefined ? local : normalize(external);
  const setValue = (next: T) => {
    if (external === undefined) setLocal(next);
  };
  return [value, setValue] as const;
}

function IconSvg({ name }: { name: IconName }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    focusable: false,
  };
  if (name === "check") {
    return <svg {...common}><polyline points="3.5 8.5 6.5 11.5 12.5 4.5" /></svg>;
  }
  if (name === "warning") {
    return (
      <svg {...common}>
        <path d="M8 2.5 14 13H2L8 2.5Z" />
        <path d="M8 6.5v3" />
        <circle cx="8" cy="11" r="0.55" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (name === "clock") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="6" />
        <polyline points="8 4.5 8 8 10.5 9.5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v3.8" />
      <circle cx="8" cy="5" r="0.55" fill="currentColor" stroke="none" />
    </svg>
  );
}

function ImageIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2.5 11.5 6 8l2.5 2.5 2-2 3 3" />
      <circle cx="10.5" cy="5.5" r="1" />
    </svg>
  );
}

function LayoutView({ kind, props, children }: {
  kind: "box" | "row" | "column" | "grid" | "card";
  props: Record<string, unknown>;
  children: ReactNode;
}) {
  const title = str(props.title);
  const gap = oneOf(props.gap, GAPS, "md");
  const align = props.align === undefined ? undefined : oneOf(props.align, ALIGNS, "start");
  const width = oneOf(props.width, WIDTHS, "auto");
  const columns = props.columns === 2 || props.columns === 3 || props.columns === 4 ? props.columns : 2;
  const className = `response-view response-layout response-layout--${kind}`;
  const attributes = {
    "data-gap": gap,
    "data-align": align,
    "data-columns": kind === "grid" ? columns : undefined,
    "data-width": width,
  };
  const body = (
    <>
      {title ? <h3 className="response-layout-title" dir="auto">{title}</h3> : null}
      <div className="response-layout-items">{children}</div>
    </>
  );
  return title
    ? <section className={className} {...attributes}>{body}</section>
    : <div className={className} {...attributes}>{body}</div>;
}

function TextualView({ kind, props }: { kind: "text" | "heading"; props: Record<string, unknown> }) {
  const tone = oneOf(props.tone, TONES, "default");
  const size = oneOf(props.size, SIZES, "md");
  const text = str(props.text);
  const className = `response-view response-${kind} response-tone-${tone} response-size-${size}`;
  return kind === "heading"
    ? <h3 className={className} dir="auto">{text}</h3>
    : <p className={className} dir="auto">{text}</p>;
}

function IconView({ props }: { props: Record<string, unknown> }) {
  const name = oneOf(props.name, ICON_NAMES, "info");
  const label = str(props.label);
  return (
    <span className={`response-view response-icon response-icon--${name}`} role="img" aria-label={label} title={label}>
      <IconSvg name={name} />
    </span>
  );
}

function MetricView({ props }: { props: Record<string, unknown> }) {
  const label = str(props.label);
  const raw = props.value;
  const value = typeof raw === "number" ? String(raw) : str(raw);
  const unit = str(props.unit);
  const tone = oneOf(props.tone, TONES, "default");
  return (
    <dl className="response-view response-metric">
      <dt className="response-metric-label" dir="auto">{label}</dt>
      <dd className={`response-metric-value response-tone-${tone}`}>
        <span dir="auto">{value}</span>
        {unit ? <span className="response-metric-unit" dir="auto">{unit}</span> : null}
      </dd>
    </dl>
  );
}

function ProgressView({ props }: { props: Record<string, unknown> }) {
  const label = str(props.label);
  const max = numberProp(props.max, 0);
  const safeMax = max > 0 ? max : 1;
  const value = clamp(numberProp(props.value, 0), 0, safeMax);
  const percent = Math.round(value / safeMax * 100);
  const labelId = useId();
  return (
    <div className="response-view response-progress">
      <div className="response-progress-head">
        <span id={labelId} className="response-progress-label" dir="auto">{label}</span>
        <span className="response-progress-value" aria-hidden="true">{percent}%</span>
      </div>
      <progress max={safeMax} value={value} aria-labelledby={labelId} />
    </div>
  );
}

function TimelineView({ props }: { props: Record<string, unknown> }) {
  const items: unknown[] = Array.isArray(props.items) ? props.items : [];
  return (
    <ol className="response-view response-timeline">
      {items.map((raw, index) => {
        const item = isRecord(raw) ? raw : {};
        const date = str(item.date);
        const title = str(item.title);
        const detail = str(item.detail);
        return (
          <li key={index} className="response-timeline-item">
            <span className="response-timeline-date" dir="auto">{date}</span>
            <span className="response-timeline-title" dir="auto">{title}</span>
            {detail ? <p className="response-timeline-detail" dir="auto">{detail}</p> : null}
          </li>
        );
      })}
    </ol>
  );
}

function ComparisonView({ props }: { props: Record<string, unknown> }) {
  const items: unknown[] = Array.isArray(props.items) ? props.items : [];
  return (
    <dl className="response-view response-comparison">
      {items.map((raw, index) => {
        const item = isRecord(raw) ? raw : {};
        return (
          <div key={index} className="response-comparison-item">
            <dt className="response-comparison-title" dir="auto">{str(item.title)}</dt>
            <dd className="response-comparison-detail" dir="auto">{str(item.detail)}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function httpsHost(src: string): string | null {
  try {
    const url = new URL(src);
    return url.protocol === "https:" && url.hostname ? url.hostname : null;
  } catch {
    return null;
  }
}

function ImageView({ props }: { props: Record<string, unknown> }) {
  const { t } = useI18n();
  const src = str(props.src);
  const alt = str(props.alt);
  const ratio = oneOf(props.ratio, RATIOS, "auto");
  const host = httpsHost(src);
  const [armed, setArmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  function load() {
    setFailed(false);
    setArmed(true);
    setAttempt((count) => count + 1);
  }

  const prompt = (
    <div className="response-image-prompt">
      {host ? <span className="response-image-host" dir="ltr">{host}</span> : null}
      {alt ? <span className="response-image-alt" dir="auto">{alt}</span> : null}
      {failed ? <p className="response-image-error" role="alert">{t("files.imageLoadFailed")}</p> : null}
      {host ? (
        <button type="button" className="response-image-load" onClick={load}>
          <ImageIcon />
          <span>{t("chat.previewImage")}</span>
        </button>
      ) : null}
    </div>
  );

  return (
    <figure className="response-view response-image" data-ratio={ratio}>
      {armed && host && !failed ? (
        <div className="response-image-frame" data-ratio={ratio}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={attempt}
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            decoding="async"
            onError={() => {
              setArmed(false);
              setFailed(true);
            }}
          />
        </div>
      ) : prompt}
    </figure>
  );
}

function GalleryView({ props }: { props: Record<string, unknown> }) {
  const items: unknown[] = Array.isArray(props.items) ? props.items : [];
  return (
    <ul className="response-view response-gallery">
      {items.map((raw, index) => {
        const item = isRecord(raw) ? raw : {};
        return (
          <li key={index}>
            <ImageView props={{ src: str(item.src), alt: str(item.alt) }} />
          </li>
        );
      })}
    </ul>
  );
}

function CheckboxView({ props, value, onChange }: {
  props: Record<string, unknown>;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const label = str(props.label);
  const id = useId();
  const [checked, setChecked] = useSyncedValue<boolean>(
    value === undefined ? undefined : value === true,
    (next) => next === true,
    () => false,
  );
  return (
    <label className="response-view response-control response-control--checkbox" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          const next = event.target.checked;
          setChecked(next);
          onChange(next);
        }}
      />
      <span className="response-control-label" dir="auto">{label}</span>
    </label>
  );
}

function boundNumber(props: Record<string, unknown>) {
  const first = numberProp(props.min, 0);
  const second = numberProp(props.max, 100);
  const min = Math.min(first, second);
  const max = Math.max(first, second);
  const rawStep = numberProp(props.step, 1);
  const step = rawStep > 0 ? rawStep : 1;
  return { min, max, step };
}

function SliderView({ props, value, onChange }: {
  props: Record<string, unknown>;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const { min, max, step } = boundNumber(props);
  const label = str(props.label);
  const id = useId();
  const external = value === undefined ? undefined : typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : min;
  const [current, setCurrent] = useSyncedValue<number>(
    external,
    (next) => clamp(next, min, max),
    () => min,
  );
  return (
    <div className="response-view response-control response-control--slider">
      <label className="response-control-label" htmlFor={id} dir="auto">{label}</label>
      <div className="response-slider-row">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={current}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            if (!Number.isFinite(parsed)) return;
            const next = clamp(parsed, min, max);
            setCurrent(next);
            onChange(next);
          }}
        />
        <output className="response-control-value" htmlFor={id}>{current}</output>
      </div>
    </div>
  );
}

function stepAligned(value: number, min: number, step: number): boolean {
  const units = (value - min) / step;
  return Math.abs(units - Math.round(units)) < 1e-7;
}

function NumberView({ props, value, onChange }: {
  props: Record<string, unknown>;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const { min, max, step } = boundNumber(props);
  const label = str(props.label);
  const id = useId();
  const external = value === undefined ? undefined : typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : min;
  const [uncontrolled, setUncontrolled] = useState(min);
  const [draft, setDraft] = useState<string | null>(null);
  const current = external ?? uncontrolled;

  // A new external value wins over an unfinished local edit.
  useEffect(() => {
    setDraft(null);
  }, [external]);

  function parseDraft(text: string): number | null {
    if (text.trim() === "") return null;
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null;
    if (!stepAligned(parsed, min, step)) return null;
    return parsed;
  }

  function commit() {
    if (draft === null) return;
    const parsed = parseDraft(draft);
    setDraft(null);
    if (parsed === null || parsed === current) return;
    if (external === undefined) setUncontrolled(parsed);
    onChange(parsed);
  }

  const display = draft ?? String(current);
  const invalid = draft !== null && parseDraft(draft) === null;

  return (
    <div className="response-view response-control response-control--number">
      <label className="response-control-label" htmlFor={id} dir="auto">{label}</label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={display}
        aria-invalid={invalid ? true : undefined}
        onChange={(event) => {
          const nextDraft = event.target.value;
          const parsed = parseDraft(nextDraft);
          setDraft(nextDraft);
          if (parsed === null) return;
          // A complete value falls straight back to the authoritative value:
          // an accepted update shows the new external value, a rejected one
          // the previous valid value. Only incomplete edits stay as a draft.
          setDraft(null);
          if (external === undefined) setUncontrolled(parsed);
          onChange(parsed);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            setDraft(null);
          }
        }}
      />
    </div>
  );
}

function InputView({ props, value, onChange }: {
  props: Record<string, unknown>;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const label = str(props.label);
  const id = useId();
  const [text, setText] = useSyncedValue<string>(
    value === undefined ? undefined : typeof value === "string" ? value : "",
    (next) => sliceText(next, 0, 256),
    () => "",
  );
  return (
    <div className="response-view response-control response-control--input">
      <label className="response-control-label" htmlFor={id} dir="auto">{label}</label>
      <input
        id={id}
        type="text"
        maxLength={256}
        autoComplete="off"
        dir="auto"
        value={text}
        onChange={(event) => {
          const next = sliceText(event.target.value, 0, 256);
          setText(next);
          onChange(next);
        }}
      />
    </div>
  );
}

function RadioView({ props, value, onChange }: {
  props: Record<string, unknown>;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const label = str(props.label);
  const options = Array.isArray(props.options)
    ? props.options.filter((item): item is string => typeof item === "string")
    : [];
  const name = useId();
  const first = options[0] ?? "";
  const [selected, setSelected] = useSyncedValue<string>(
    value === undefined ? undefined : typeof value === "string" ? value : "",
    (next) => options.includes(next) ? next : first,
    () => first,
  );
  return (
    <fieldset className="response-view response-control response-control--radio">
      <legend className="response-control-label" dir="auto">{label}</legend>
      <div className="response-radio-options">
        {options.map((option, index) => (
          <label key={`${index}-${option}`} className="response-radio-option">
            <input
              type="radio"
              name={name}
              value={option}
              checked={selected === option}
              onChange={() => {
                setSelected(option);
                onChange(option);
              }}
            />
            <span dir="auto">{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function SelectView({ props, value, onChange }: {
  props: Record<string, unknown>;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const label = str(props.label);
  const id = useId();
  const options = Array.isArray(props.options)
    ? props.options.filter((item): item is string => typeof item === "string")
    : [];
  const first = options[0] ?? "";
  const [selected, setSelected] = useSyncedValue<string>(
    value === undefined ? undefined : typeof value === "string" ? value : "",
    (next) => options.includes(next) ? next : first,
    () => first,
  );
  return (
    <div className="response-view response-control response-control--select">
      <label className="response-control-label" htmlFor={id} dir="auto">{label}</label>
      <select
        id={id}
        value={selected}
        onChange={(event) => {
          const next = event.target.value;
          setSelected(next);
          onChange(next);
        }}
      >
        {options.map((option, index) => (
          <option key={`${index}-${option}`} value={option} dir="auto">{option}</option>
        ))}
      </select>
    </div>
  );
}

function TabsView({ props, children, value, onChange }: {
  props: Record<string, unknown>;
  children: ReactNode;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const label = str(props.label);
  const panels = childrenOf(children);
  const options = Array.isArray(props.options)
    ? props.options.filter((item): item is string => typeof item === "string")
    : [];
  const first = options[0] ?? "";
  const base = useId();
  const [selected, setSelected] = useSyncedValue<string>(
    value === undefined ? undefined : typeof value === "string" ? value : "",
    (next) => options.includes(next) ? next : first,
    () => first,
  );
  const activeIndex = options.includes(selected) ? options.indexOf(selected) : 0;
  const tabsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const labelId = `${base}-label`;
  const panelId = `${base}-panel`;

  function choose(index: number) {
    const next = options[index];
    if (next === undefined) return;
    setSelected(next);
    onChange(next);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (options.length === 0) return;
    let nextIndex: number | null = null;
    const rtl = typeof window !== "undefined" && window.getComputedStyle(event.currentTarget).direction === "rtl";
    if (event.key === "ArrowRight") {
      nextIndex = rtl ? (index - 1 + options.length) % options.length : (index + 1) % options.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = rtl ? (index + 1) % options.length : (index - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    tabsRef.current[nextIndex]?.focus();
    choose(nextIndex);
  }

  return (
    <div className="response-view response-tabs">
      {label ? <div id={labelId} className="response-control-label" dir="auto">{label}</div> : null}
      <div
        className="response-tabs-list"
        role="tablist"
        aria-labelledby={label ? labelId : undefined}
      >
        {options.map((option, index) => {
          const active = index === activeIndex;
          return (
            <button
              key={`${index}-${option}`}
              ref={(node) => { tabsRef.current[index] = node; }}
              type="button"
              role="tab"
              id={`${base}-tab-${index}`}
              aria-selected={active}
              aria-controls={active ? panelId : undefined}
              tabIndex={active ? 0 : -1}
              className="response-tab"
              dir="auto"
              onClick={() => choose(index)}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              {option}
            </button>
          );
        })}
      </div>
      {options.length > 0 ? (
        <div
          key={activeIndex}
          className="response-tabs-panel"
          role="tabpanel"
          id={panelId}
          aria-labelledby={`${base}-tab-${activeIndex}`}
        >
          {panels[activeIndex] ?? null}
        </div>
      ) : null}
    </div>
  );
}

function ExpandView({ props, children, value, onChange }: {
  props: Record<string, unknown>;
  children: ReactNode;
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  const label = str(props.label);
  const panelId = useId();
  const [open, setOpen] = useSyncedValue<boolean>(
    value === undefined ? undefined : value === true,
    (next) => next === true,
    () => false,
  );
  return (
    <div className="response-view response-expand">
      <button
        type="button"
        className="response-expand-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          const next = !open;
          setOpen(next);
          onChange(next);
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <polyline points="4 6 8 10 12 6" />
        </svg>
        <span dir="auto">{label}</span>
      </button>
      <div className="response-expand-panel" id={panelId} hidden={!open}>{children}</div>
    </div>
  );
}

function Noop() {}

export function ResponseView({ type, props, children, value, onChange }: ResponseViewProps) {
  const data = props && typeof props === "object" ? props : {};
  const kids = childrenOf(children);
  const change = typeof onChange === "function" ? onChange : Noop;
  switch (type) {
    case "box":
    case "row":
    case "column":
    case "grid":
    case "card":
      return <LayoutView kind={type} props={data}>{kids}</LayoutView>;
    case "divider":
      return <hr className="response-view response-divider" />;
    case "text":
    case "heading":
      return <TextualView kind={type} props={data} />;
    case "icon":
      return <IconView props={data} />;
    case "metric":
      return <MetricView props={data} />;
    case "progress":
      return <ProgressView props={data} />;
    case "timeline":
      return <TimelineView props={data} />;
    case "comparison":
      return <ComparisonView props={data} />;
    case "image":
      return <ImageView props={data} />;
    case "gallery":
      return <GalleryView props={data} />;
    case "checkbox":
      return <CheckboxView props={data} value={value} onChange={change} />;
    case "slider":
      return <SliderView props={data} value={value} onChange={change} />;
    case "number":
      return <NumberView props={data} value={value} onChange={change} />;
    case "input":
      return <InputView props={data} value={value} onChange={change} />;
    case "radio":
      return <RadioView props={data} value={value} onChange={change} />;
    case "select":
      return <SelectView props={data} value={value} onChange={change} />;
    case "tabs":
      return <TabsView props={data} value={value} onChange={change}>{kids}</TabsView>;
    case "expand":
      return <ExpandView props={data} value={value} onChange={change}>{kids}</ExpandView>;
    default:
      return null;
  }
}
