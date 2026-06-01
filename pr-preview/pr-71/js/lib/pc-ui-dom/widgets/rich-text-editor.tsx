// RichTextEditor — the editor SURFACE chrome we own around a native
// contenteditable region (spec §Widget catalog, "DOM-only"). v1's canonical
// source is Page's editor surface — NOT ProseMirror: a native
// `contenteditable` div driven by document.execCommand from the toolbar.
//   v1: js/apps/page/template.html  (<div class="write-editor" contenteditable>)
//       js/apps/page/style.css      (.write-editor chrome — replicated below)
//
// matchTarget = CHROME-ONLY: this widget owns the framed editing surface (its
// box model, serif typography, background, empty-state placeholder, read-only
// tint). The toolbar/statusbar that wrap it in Page are NOT part of this widget;
// the live text the user types is the native contenteditable residual.
//
// Emotion-only (the v2 CSS model): every visual is a `style:{}` on a primitive —
// NO `.cb-*` / `px-*` class hooks, NO adopting v1's css/*.css, token colors only
// (var(--bg-input), rgb(var(--c-fg) / α), rgb(var(--c-accent) / α)), cursors via
// var(--cursor-*). The `.write-editor` computed style is RE-CREATED here, not
// imported. v1 cursor rules for `[contenteditable]` live in css/cursors.css
// globally; v2 apps must declare their own, so they are baked into the surface
// style (text cursor when editable, default cursor when read-only).
//
// HOST REALM (pc-ui-dom): it realizes to a native contenteditable surface, but
// the builder is PURE — it returns an inert ElementSpec (see
// js/lib/pc-ui/primitives/spec.ts), so the compartment gets plain DATA, no DOM.
//
// Authored in JSX (spec line 187): the raw `<div>` intrinsic routes through the
// jsx-runtime's buildSpec — the SAME builder a direct call used — so style /
// attrs / children are projected IDENTICALLY. We use a raw intrinsic (not Box)
// so the host realizes a real contenteditable surface: Box only projects a fixed
// attr allowlist, and this widget needs the `contenteditable` / `spellcheck`
// inert attrs the renderer applies via setAttribute. The emitted spec stays
// inert DATA — no DOM node escapes.
import type { ElementSpec, StyleObject, WidgetTree } from "/js/lib/pc-ui/types.ts";

export interface RichTextEditorProps {
  // Surface dimensions in px (the framed editing area). v1's editor flex-fills
  // its window; the gallery sample fixes a 260×130 box.
  width?: number;
  height?: number;
  // Initial editable content. Empty (or omitted) shows the placeholder.
  content?: string;
  // Read-only surface — accent-tinted background + default cursor, matching v1's
  // `.write-editor[contenteditable="false"]` (Page's read-only toggle).
  readOnly?: boolean;
  // Placeholder shown via `:empty::before` when the surface has no content.
  // Matches v1's hardcoded 'Start typing…'.
  placeholder?: string;
  style?: StyleObject;
}

// v1 `.write-editor` chrome constants (js/apps/page/style.css:67-100).
const PADDING = "16px 20px";
const FONT_FAMILY = "'Times New Roman', Times, serif";
const FONT_SIZE = "14px";
const LINE_HEIGHT = 1.5;

export function RichTextEditor(props: RichTextEditorProps = {}): ElementSpec {
  const width = props.width ?? 260;
  const height = props.height ?? 130;
  const readOnly = props.readOnly === true;
  const placeholder = props.placeholder ?? "Start typing…";
  const content = props.content ?? "";

  // The faithful `.write-editor` computed style. Editable state uses the text
  // cursor (v1 inherits it from css/cursors.css' `[contenteditable]` rule); the
  // empty-state placeholder is the `:empty::before` pseudo (so it appears only
  // when the surface is truly empty); the read-only branch carries v1's
  // accent/0.04 tint + default cursor.
  const style: StyleObject = {
    boxSizing: "border-box",
    width: `${width}px`,
    height: `${height}px`,
    overflowY: "auto",
    padding: PADDING,
    fontFamily: FONT_FAMILY,
    fontSize: FONT_SIZE,
    lineHeight: LINE_HEIGHT,
    background: readOnly ? "rgb(var(--c-accent) / 0.04)" : "var(--bg-input)",
    color: "rgb(var(--c-fg))",
    outline: 0,
    cursor: readOnly ? "var(--cursor-default)" : "var(--cursor-text)",
    // v1: `.write-editor:empty::before { content: 'Start typing…'; … }`.
    "&:empty::before": {
      content: `'${placeholder}'`,
      color: "rgb(var(--c-fg) / 0.45)",
      pointerEvents: "none",
    },
    ...(props.style ?? {}),
  };

  // Empty content stays `undefined` (not "") so the renderer leaves the surface
  // truly empty — the `:empty::before` placeholder only shows when the
  // contenteditable has no child nodes. An empty-string child would realize an
  // empty text node and suppress the placeholder.
  const children = (content === "" ? undefined : content) as WidgetTree | undefined;

  // Raw `<div>` intrinsic (NOT Box) so the inert `contenteditable` / `spellcheck`
  // attrs pass through to the realized surface. jsx() routes these extra props
  // through buildSpec's attr allowlist, so the emitted spec matches the prior
  // hand-built `{ _pcui:"el", tag:"div", style, attrs, children }` exactly.
  return (
    <div
      contenteditable={readOnly ? "false" : "true"}
      spellcheck="false"
      style={style}
    >
      {children}
    </div>
  ) as ElementSpec;
}
