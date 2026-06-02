// RichTextEditor — the editor SURFACE chrome we own around a native
// `contenteditable` region (spec §Widget catalog, "DOM-only"). The live text the
// user types is the browser's contenteditable rendering; what THIS widget owns —
// and what the chrome-only parity diff covers — is the framed editing box (its
// border, background, padding, typography).
//
// matchTarget = CHROME-ONLY. The faithful reference render is the v1 widget
// gallery's `rich-text-editor` cell
// (scripts/visual/widgets/v1-gallery/boot.js:768), which represents the editing
// surface as a single bordered box:
//   container — width×height box, 1px solid rgb(var(--c-accent) / 0.4) border,
//               background var(--bg-input), padding 8px, 'Cairo' sans-serif,
//               color rgb(var(--c-fg) / 0.9), overflow auto, holding the content
//               text node.
// Both galleries render this same representation so the diff is apples-to-apples.
// (We do NOT reproduce Page's richer `.write-editor` chrome — serif body /
// 16px 20px padding / :empty placeholder — because the parity reference is the
// gallery box above, not Page's window-filling editor.)
//
// Emotion-only (the v2 CSS model): every visual is a `style:{}` on a primitive —
// NO `.cb-*` / `px-*` class hooks, NO adopting v1's css/*.css, token colors only
// (var(--bg-input), rgb(var(--c-fg) / α), rgb(var(--c-accent) / α)), cursors via
// var(--cursor-*). The v1 chrome is RE-CREATED here, not imported.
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
  // its window; the gallery sample fixes a 220×90 box centered in a 260×130 cell.
  width?: number;
  height?: number;
  // Initial editable content. Empty (or omitted) renders an empty surface.
  content?: string;
  // Read-only surface — default cursor instead of the text caret.
  readOnly?: boolean;
  style?: StyleObject;
}

// v1 `rich-text-editor` chrome constants (v1-gallery boot.js `rich-text-editor(s)`).
const FONT_FAMILY = "'Cairo', sans-serif";
// v1 renders inside css/base.css, whose `html, body` set `font-size: 14px` +
// `letter-spacing: 0.03em` — INHERITED properties the box (which sets only its
// own font-family) picks up. The v2 shadow only adopts reset.css (no such
// baseline), so we re-declare both here to match v1's exact glyph metrics.
const FONT_SIZE = "14px";
const LETTER_SPACING = "0.03em";
const PADDING = "8px";

export function RichTextEditor(props: RichTextEditorProps = {}): ElementSpec {
  const width = props.width ?? 220;
  const height = props.height ?? 90;
  const readOnly = props.readOnly === true;
  const content = props.content ?? "";

  // The faithful v1-gallery box: bordered var(--bg-input) surface, 8px padding,
  // Cairo sans-serif at the inherited 14px/0.03em, accent-tinted hairline border.
  // Editable state uses the text caret; read-only uses the default cursor.
  const style: StyleObject = {
    boxSizing: "border-box",
    width: `${width}px`,
    height: `${height}px`,
    overflow: "auto",
    padding: PADDING,
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    background: "var(--bg-input)",
    fontFamily: FONT_FAMILY,
    fontSize: FONT_SIZE,
    letterSpacing: LETTER_SPACING,
    color: "rgb(var(--c-fg) / 0.9)",
    outline: 0,
    cursor: readOnly ? "var(--cursor-default)" : "var(--cursor-text)",
    ...props.style,
  };

  // Empty content stays `undefined` (not "") so the renderer leaves the surface
  // truly empty — an empty-string child would realize a stray empty text node.
  // Annotation (not assertion): string and undefined are both members of WidgetTree.
  const children: WidgetTree | undefined = content === "" ? undefined : content;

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
  );
}
