// Element widgets — thin wrappers around the underlying HTML host
// elements. Apps compose from this set + the higher-level widgets
// instead of reaching for `h()` directly, so the "public surface" of
// pc-ui stays the widget catalog (not whatever `h()` happens to
// accept). Each takes a props bag + variadic children; children may
// include strings, numbers, nodes, arrays, or reactive functions —
// the renderer handles all of them.

import { h } from "../renderer.js";

/** Generic `<div>` passthrough. Use Box for flex/grid-styled containers. */
export function Container(props, ...children) {
  return h("div", props || {}, ...children);
}

/** `<span>` — inline. Most-used widget by volume; reactive text via
 *  `text: () => …` or just pass children. */
export function Span(props, ...children) {
  return h("span", props || {}, ...children);
}

/** `<aside>` — semantic sidebar wrapper. (The OS-chrome Sidebar
 *  widget wraps `<cb-sidebar>` instead.) */
export function Aside(props, ...children) {
  return h("aside", props || {}, ...children);
}

/** `<section>`. */
export function Section(props, ...children) {
  return h("section", props || {}, ...children);
}

/** `<main>` — primary content landmark. */
export function Main(props, ...children) {
  return h("main", props || {}, ...children);
}

/** `<nav>` — navigation landmark. */
export function Nav(props, ...children) {
  return h("nav", props || {}, ...children);
}

/** `<header>` — banner / page-header landmark. */
export function Header(props, ...children) {
  return h("header", props || {}, ...children);
}

/** `<footer>` — page-footer landmark. */
export function Footer(props, ...children) {
  return h("footer", props || {}, ...children);
}

/** Heading — `level: 1..6` (defaults to 1). */
export function Heading(props, ...children) {
  const { level, ...rest } = props || {};
  const lvl = Math.min(6, Math.max(1, level || 1));
  return h(`h${lvl}`, rest, ...children);
}

/** `<p>`. */
export function Paragraph(props, ...children) {
  return h("p", props || {}, ...children);
}

/** `<pre>` — preformatted text (whitespace-preserving). */
export function Pre(props, ...children) {
  return h("pre", props || {}, ...children);
}

/** `<code>` — inline monospace. */
export function Code(props, ...children) {
  return h("code", props || {}, ...children);
}

/** `<strong>`. */
export function Strong(props, ...children) {
  return h("strong", props || {}, ...children);
}

/** `<em>`. */
export function Em(props, ...children) {
  return h("em", props || {}, ...children);
}

/** `<hr>` divider. */
export function Divider(props) {
  return h("hr", props || {});
}

/** `<a>` anchor. Pass `href`, `target`, etc. through props. */
export function Anchor(props, ...children) {
  return h("a", props || {}, ...children);
}

/** `<ul>` (or `<ol>` when `ordered: true`). */
export function List(props, ...children) {
  const { ordered, ...rest } = props || {};
  return h(ordered ? "ol" : "ul", rest, ...children);
}

/** `<li>`. */
export function ListItem(props, ...children) {
  return h("li", props || {}, ...children);
}

/** `<details>` — native disclosure widget. Pass `open: true` to start
 *  expanded. Native expand/collapse on summary click is preserved. */
export function Details(props, ...children) {
  return h("details", props || {}, ...children);
}

/** `<summary>` — the always-visible header of a `<details>` element. */
export function Summary(props, ...children) {
  return h("summary", props || {}, ...children);
}

/** HTML `<label>` — associates a click target with a form control.
 *  Different from pc-ui's variant-styled `Label` text widget. Used for
 *  pairing a caption span with an input/checkbox/etc. */
export function FieldLabel(props, ...children) {
  return h("label", props || {}, ...children);
}

/** `<form>` — pass `onSubmit` to intercept submission. */
export function Form(props, ...children) {
  return h("form", props || {}, ...children);
}

/** `<table>`. For data tables, prefer the Table widget (cb-table). */
export function HTMLTable(props, ...children) {
  return h("table", props || {}, ...children);
}
export function THead(props, ...children) {
  return h("thead", props || {}, ...children);
}
export function TBody(props, ...children) {
  return h("tbody", props || {}, ...children);
}
export function TR(props, ...children) {
  return h("tr", props || {}, ...children);
}
export function TH(props, ...children) {
  return h("th", props || {}, ...children);
}
export function TD(props, ...children) {
  return h("td", props || {}, ...children);
}
