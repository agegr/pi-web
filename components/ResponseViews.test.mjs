import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ResponseView, RESPONSE_VIEW_TYPES } = await jiti.import("./ResponseViews.tsx");

const noop = () => {};

function render(type, props = {}, children = [], extra = {}) {
  return renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(ResponseView, { type, props, onChange: noop, ...extra }, ...children),
  ));
}

function inputTag(html, type) {
  return html.match(new RegExp(`<input[^>]*type="${type}"[^>]*>`))?.[0] ?? "";
}

test("supported view list contains layouts, content, media and native controls", () => {
  assert.deepEqual([...RESPONSE_VIEW_TYPES].sort(), [
    "box", "card", "checkbox", "column", "comparison", "divider", "expand", "gallery", "grid",
    "heading", "icon", "image", "input", "metric", "number", "progress", "radio", "row", "select",
    "slider", "tabs", "text", "timeline",
  ].sort());
  assert.equal(render("button", { label: "External" }), "");
  assert.equal(render("chart", { labels: ["A", "B"] }), "");
  assert.equal(render("unknown", {}), "");
});

test("layouts render semantic titles, children and style attributes from allowed enums", () => {
  const box = render("box", { title: "Summary", gap: "sm", align: "center", width: "full" }, ["Body"]);
  assert.match(box, /<section class="response-view response-layout response-layout--box"/);
  assert.match(box, /data-gap="sm"/);
  assert.match(box, /data-align="center"/);
  assert.match(box, /data-width="full"/);
  assert.match(box, /<h3 class="response-layout-title" dir="auto">Summary<\/h3>/);
  assert.match(box, /<div class="response-layout-items">Body<\/div>/);

  const plain = render("row", { gap: "lg", align: "end", width: "auto" }, ["A", "B"]);
  assert.match(plain, /^<div class="response-view response-layout response-layout--row"/);
  assert.match(plain, /data-gap="lg"/);
  assert.match(plain, /data-align="end"/);
  assert.match(plain, /data-width="auto"/);
  assert.doesNotMatch(plain, /<section|<h3/);

  for (const kind of ["column", "card"]) {
    const html = render(kind, { gap: "md" }, ["x"]);
    assert.match(html, new RegExp(`response-layout--${kind}`));
  }

  const grid = render("grid", { columns: 3, gap: "md" }, ["A", "B", "C"]);
  assert.match(grid, /response-layout--grid/);
  assert.match(grid, /data-columns="3"/);
  assert.match(grid, /data-gap="md"/);

  const invalid = render("grid", { gap: "huge", align: "top", width: "narrow", columns: 9 }, ["x"]);
  assert.match(invalid, /data-gap="md"/);
  assert.match(invalid, /data-align="start"/);
  assert.match(invalid, /data-width="auto"/);
  assert.match(invalid, /data-columns="2"/);

  assert.match(render("divider"), /^<hr class="response-view response-divider"\/>$/);
});

test("text, headings, icons, metrics and progress use theme classes and safe text", () => {
  const hostile = `<img src="https://bad.invalid/a.png" onerror="alert(1)">`;
  const text = render("text", { text: hostile, tone: "success", size: "lg" });
  assert.match(text, /class="response-view response-text response-tone-success response-size-lg"/);
  assert.match(text, /^<p /);
  assert.match(text, /&lt;img/);
  assert.doesNotMatch(text, /<img\b|onerror="/);

  const heading = render("heading", { text: "Result", tone: "warning", size: "md" });
  assert.match(heading, /^<h3 class="response-view response-heading response-tone-warning response-size-md"/);
  assert.match(heading, />Result<\/h3>$/);

  const icon = render("icon", { name: "warning", label: "Warning label" });
  assert.match(icon, /role="img"/);
  assert.match(icon, /aria-label="Warning label"/);
  assert.match(icon, /title="Warning label"/);
  assert.match(icon, /<svg[^>]*aria-hidden="true"/);
  assert.match(icon, /response-icon--warning/);

  const metric = render("metric", { label: "Latency", value: 42, unit: "ms", tone: "danger" });
  assert.match(metric, /^<dl class="response-view response-metric"/);
  assert.match(metric, /<dt class="response-metric-label" dir="auto">Latency<\/dt>/);
  assert.match(metric, /class="response-metric-value response-tone-danger"/);
  assert.match(metric, />42<\/span><span class="response-metric-unit" dir="auto">ms<\/span><\/dd>/);

  const fixture = { label: "Done", value: 5, max: 10 };
  const progress = render("progress", fixture);
  assert.match(progress, /response-progress-label/);
  assert.match(progress, />50%</);
  assert.match(progress, /<progress max="10" value="5"/);
  assert.match(progress, /aria-labelledby="[^"]+"/);

  const over = render("progress", { label: "Over", value: 20, max: 10 });
  assert.match(over, /<progress max="10" value="10"/);
  assert.match(over, />100%</);

  const under = render("progress", { label: "Under", value: -3, max: 10 });
  assert.match(under, /<progress max="10" value="0"/);
  assert.match(under, />0%</);

  const broken = render("progress", { label: "Bad", value: 1, max: 0 });
  assert.match(broken, /<progress max="1" value="1"/);
});

test("timeline and comparison are real lists with escaped content", () => {
  const timeline = render("timeline", {
    items: [
      { date: "Jan 1", title: "First <step>", detail: "Detail" },
      { date: "Jan 2", title: "Second" },
    ],
  });
  assert.match(timeline, /^<ol class="response-view response-timeline"/);
  assert.equal(timeline.match(/<li /g)?.length, 2);
  assert.match(timeline, /response-timeline-date" dir="auto">Jan 1</);
  assert.match(timeline, /response-timeline-title" dir="auto">First &lt;step&gt;</);
  assert.match(timeline, /response-timeline-detail" dir="auto">Detail</);
  assert.equal(timeline.match(/response-timeline-detail/g)?.length, 1);

  const comparison = render("comparison", {
    items: [
      { title: "Before", detail: "Slow" },
      { title: "After", detail: "Fast <b>now</b>" },
    ],
  });
  assert.match(comparison, /^<dl class="response-view response-comparison"/);
  assert.equal(comparison.match(/response-comparison-item/g)?.length, 2);
  assert.match(comparison, /<dt class="response-comparison-title" dir="auto">Before<\/dt>/);
  assert.match(comparison, /<dd class="response-comparison-detail" dir="auto">Fast &lt;b&gt;now&lt;\/b&gt;<\/dd>/);
});

test("images show only host and alt first, never load automatically and reject non-https", () => {
  const src = "https://cdn.example.com/private/chart.png?token=secret";
  const html = render("image", { src, alt: "Build chart", ratio: "wide" });
  assert.match(html, /^<figure class="response-view response-image" data-ratio="wide"/);
  assert.match(html, /response-image-host" dir="ltr">cdn\.example\.com</);
  assert.match(html, /response-image-alt" dir="auto">Build chart</);
  assert.match(html, /<button type="button" class="response-image-load"/);
  assert.match(html, /Preview image/);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /private|token|secret/);
  assert.doesNotMatch(html, /referrerpolicy/i);

  for (const bad of ["http://cdn.example.com/a.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "not a url"]) {
    const badHtml = render("image", { src: bad, alt: "Fallback alt" });
    assert.match(badHtml, /Fallback alt/);
    assert.doesNotMatch(badHtml, /<img|<button|javascript:|data:/);
    assert.doesNotMatch(badHtml, /response-image-load/);
  }

  const gallery = render("gallery", {
    items: [
      { src: "https://a.example.com/one.png", alt: "One" },
      { src: "https://b.example.com/two.png", alt: "Two" },
    ],
  });
  assert.match(gallery, /^<ul class="response-view response-gallery"/);
  assert.equal(gallery.match(/<li>/g)?.length, 2);
  assert.equal(gallery.match(/<button/g)?.length, 2);
  assert.match(gallery, /a\.example\.com/);
  assert.match(gallery, /b\.example\.com/);
  assert.match(gallery, />One</);
  assert.match(gallery, />Two</);
  assert.doesNotMatch(gallery, /<img/);
});

test("checkbox and slider render controlled native states and bounds", () => {
  const checked = render("checkbox", { label: "Include failed" }, [], { value: true });
  assert.match(checked, /^<label class="response-view response-control response-control--checkbox"/);
  assert.match(checked, /Include failed/);
  const checkedInput = inputTag(checked, "checkbox");
  assert.match(checkedInput, /checked=""/);

  const unchecked = render("checkbox", { label: "Include skipped" }, [], { value: false });
  assert.doesNotMatch(inputTag(unchecked, "checkbox"), /checked=/);

  const slider = render("slider", { label: "Opacity", min: 0, max: 10, step: 0.5 }, [], { value: 7.5 });
  assert.match(slider, /Opacity/);
  assert.match(slider, /<input id="[^"]+" type="range" min="0" max="10" step="0.5" value="7.5"\/>/);
  assert.match(slider, /<output class="response-control-value" for="[^"]+">7\.5<\/output>/);
  assert.match(slider, /<label class="response-control-label" for="[^"]+" dir="auto">Opacity<\/label>/);

  const clamped = render("slider", { label: "Clamp", min: 0, max: 10, step: 1 }, [], { value: 99 });
  assert.match(inputTag(clamped, "range"), /value="10"/);

  const fallback = render("slider", { label: "Fallback", min: 2, max: 8, step: 1 });
  assert.match(inputTag(fallback, "range"), /min="2" max="8" step="1" value="2"/);
});

test("number accepts editable values with min/max/step and clamps invalid initial state", () => {
  const html = render("number", { label: "Retries", min: 1, max: 10, step: 1 }, [], { value: 4 });
  assert.match(html, /^<div class="response-view response-control response-control--number"/);
  assert.match(html, /Retries/);
  const input = inputTag(html, "number");
  assert.match(input, /min="1" max="10" step="1" value="4"/);
  assert.match(input, /inputmode="decimal"/i);
  assert.doesNotMatch(input, /aria-invalid/);

  const high = render("number", { label: "High", min: 1, max: 10, step: 1 }, [], { value: 99 });
  assert.match(inputTag(high, "number"), /value="10"/);
  const low = render("number", { label: "Low", min: 1, max: 10, step: 1 }, [], { value: -5 });
  assert.match(inputTag(low, "number"), /value="1"/);
  const initial = render("number", { label: "Initial", min: 1, max: 10, step: 1 });
  assert.match(inputTag(initial, "number"), /value="1"/);
});

test("text input is single-line, capped at 256 units and keeps surrogate pairs whole", () => {
  const html = render("input", { label: "Name" }, [], { value: "x".repeat(300) });
  assert.match(html, /^<div class="response-view response-control response-control--input"/);
  assert.match(html, /Name/);
  assert.doesNotMatch(html, /<textarea/);
  const input = inputTag(html, "text");
  assert.match(input, /maxlength="256"/i);
  assert.match(input, /autocomplete="off"/i);
  const value = input.match(/value="([^"]*)"/)?.[1] ?? "";
  assert.equal(value.length, 256);

  const emoji = render("input", { label: "Emoji" }, [], { value: "a".repeat(255) + "😀" });
  assert.doesNotMatch(emoji, /\uFFFD/);
  const emojiValue = inputTag(emoji, "text").match(/value="([^"]*)"/)?.[1] ?? "";
  assert.equal(emojiValue.length, 255);
});

test("radio and select expose labelled native options and fall back to the first option", () => {
  const radio = render("radio", { label: "Mode", options: ["Fast", "Careful", "Off"] }, [], { value: "Careful" });
  assert.match(radio, /^<fieldset class="response-view response-control response-control--radio"/);
  assert.match(radio, /<legend class="response-control-label" dir="auto">Mode<\/legend>/);
  const radios = [...radio.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(([tag]) => tag);
  assert.equal(radios.length, 3);
  assert.ok(radios.every((tag) => /name="[^"]+"/.test(tag) && radios[0].match(/name="([^"]+)"/)[1] === tag.match(/name="([^"]+)"/)[1]));
  assert.deepEqual(radios.map((tag) => /checked=""/.test(tag)), [false, true, false]);

  const radioFallback = render("radio", { label: "Mode", options: ["Fast", "Careful"] }, [], { value: "Unknown" });
  const fallbackRadios = [...radioFallback.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(([tag]) => tag);
  assert.deepEqual(fallbackRadios.map((tag) => /checked=""/.test(tag)), [true, false]);

  const select = render("select", { label: "Theme", options: ["Light", "Dark"] }, [], { value: "Dark" });
  assert.match(select, /<label class="response-control-label" for="[^"]+" dir="auto">Theme<\/label>/);
  assert.match(select, /<select id="[^"]+"/);
  assert.equal(select.match(/<option /g)?.length, 2);
  assert.match(select, /<option value="Dark" dir="auto" selected="">Dark<\/option>/);

  const selectFallback = render("select", { label: "Theme", options: ["Light", "Dark"] }, [], { value: "Other" });
  assert.match(selectFallback, /<option value="Light" dir="auto" selected="">Light<\/option>/);
});

test("tabs expose tab semantics, roving focus and render only the active child", () => {
  const html = render("tabs", { label: "View", options: ["Alpha", "Beta"] }, ["Alpha child", "Beta child"], { value: "Beta" });
  assert.match(html, /^<div class="response-view response-tabs"/);
  assert.match(html, /id="([^"]+)" class="response-control-label" dir="auto">View</);
  assert.match(html, /role="tablist"/);
  assert.match(html, /aria-labelledby="[^"]+"/);
  const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(([tag]) => tag);
  assert.equal(tabs.length, 2);
  assert.match(tabs[0], /aria-selected="false"/);
  assert.match(tabs[0], /tabindex="-1"/);
  assert.doesNotMatch(tabs[0], /aria-controls/);
  assert.match(tabs[1], /aria-selected="true"/);
  assert.match(tabs[1], /tabindex="0"/);
  assert.match(tabs[1], /aria-controls="[^"]+"/);
  assert.match(html, /role="tabpanel"/);
  assert.match(html, /Beta child/);
  assert.doesNotMatch(html, /Alpha child/);

  const fallback = render("tabs", { label: "View", options: ["Alpha", "Beta"] }, ["Alpha child", "Beta child"], { value: "Missing" });
  assert.match(fallback, /Alpha child/);
  assert.doesNotMatch(fallback, /Beta child/);
});

test("expand is a disclosure button controlling hidden children", () => {
  const closed = render("expand", { label: "Details" }, ["Hidden body"], { value: false });
  assert.match(closed, /^<div class="response-view response-expand"/);
  assert.match(closed, /<button type="button" class="response-expand-toggle" aria-expanded="false" aria-controls="[^"]+"/);
  assert.match(closed, /Details/);
  assert.match(closed, /class="response-expand-panel" id="[^"]+" hidden=""/);
  assert.match(closed, /Hidden body/);

  const open = render("expand", { label: "Details" }, ["Visible body"], { value: true });
  assert.match(open, /aria-expanded="true"/);
  const panel = open.match(/<div class="response-expand-panel"[^>]*>/)?.[0] ?? "";
  assert.ok(panel.length > 0);
  assert.doesNotMatch(panel, / hidden=/);
  assert.match(open, /Visible body/);

  const fallback = render("expand", { label: "Details" }, ["Body"]);
  assert.match(fallback, /aria-expanded="false"/);
});

test("the stylesheet is theme-token based, logical, responsive, touch-aware and motion-safe", () => {
  const css = readFileSync(new URL("../app/response-views.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /\b(?:rgba?|hsla?)\s*\(/i);
  assert.doesNotMatch(css, /\b(?:left|right)\s*:/);
  assert.doesNotMatch(css, /@import|url\s*\(/i);
  for (const token of ["var(--bg)", "var(--bg-subtle)", "var(--border)", "var(--text)", "var(--text-muted)", "var(--accent)", "var(--success)", "var(--warning)", "var(--danger)"]) {
    assert.ok(css.includes(token), token);
  }
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /@media \(max-width: 420px\)/);
  assert.match(css, /@media \(pointer: coarse\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.response-expand-panel\[hidden\]/);
  // Layout rules only target a layout's own items container, never a nested one.
  assert.doesNotMatch(css, /response-layout[a-z-]*(?:\[[^\]]+\])?\s+\.response-layout-items/);
  assert.match(css, /response-layout\[data-gap="sm"\]\s*>\s*\.response-layout-items/);
  assert.match(css, /response-layout--grid\s*>\s*\.response-layout-items/);
  // Markdown defaults are overridden by scoped selectors for lists, headings and dividers.
  assert.match(css, /\.response-view\.response-timeline\s*>/);
  assert.match(css, /\.response-view\.response-gallery\s*>/);
  assert.match(css, /\.response-view\.response-heading/);
  assert.match(css, /\.response-view\.response-divider/);
});

test("the view layer has no HTML injection, storage, network calls or auto-loading image", () => {
  const source = readFileSync(new URL("./ResponseViews.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML\s*=|srcDoc|eval\(|new Function/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(source, /fetch\s*\(|XMLHttpRequest|WebSocket|EventSource/);
  assert.match(source, /referrerPolicy="no-referrer"/);
  assert.match(source, /onError=/);
  assert.equal(source.match(/<img\b/g)?.length, 1);
});
