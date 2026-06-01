// CodeEditor — the editor SURFACE chrome we own around a vendored CodeMirror 6
// EditorView (spec §Widget catalog, "DOM-only"). v1's canonical source is
// `createCodeEditor` + its `baseTheme` in js/code-editor.js:140-168,230 —
// instantiated by Text / Scribe / Weave. The live syntax-highlighted text is
// CodeMirror's internal rendering; what THIS widget owns — and what the
// chrome-only parity diff covers — is the framed container + the gutter / line
// typography that frames it.
//
// matchTarget = CHROME-ONLY. The faithful reference render is the v1 widget
// gallery's `code-editor` cell (scripts/visual/widgets/v1-gallery/boot.js:777),
// which represents the CodeMirror surface as a gutter + line area:
//   container — width×height box, 1px solid rgb(var(--c-accent) / 0.4) border,
//               background var(--bg-input), display flex, VT323/14px, clipped.
//   gutter    — flex:0 0 auto, padding 6px 6px, background rgb(var(--c-accent)
//               / 0.06), color rgb(var(--c-fg) / 0.45), text-align right,
//               border-right 1px rgb(var(--c-accent) / 0.25); one row per line
//               holding the 1-based line number.
//   code      — flex:1 1 auto, padding 6px 8px, color rgb(var(--c-fg) / 0.9),
//               white-space pre; one row per source line.
// Both galleries render this same representation so the diff is apples-to-apples
// (we do NOT instantiate CodeMirror here — its token colors are out of scope).
//
// Emotion-only (the v2 CSS model): every visual is a `style:{}` on a primitive —
// NO `.cb-*` / `px-*` class hooks, NO adopting v1's css/*.css, token colors only
// (var(--bg-input), rgb(var(--c-fg) / α), rgb(var(--c-accent) / α)). The v1
// chrome is RE-CREATED here, not imported.
//
// HOST REALM (pc-ui-dom): it frames a CodeMirror surface at runtime, but the
// builder is PURE — it returns an inert ElementSpec (see
// js/lib/pc-ui/primitives/spec.ts), so the compartment gets plain DATA, no DOM.
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";

export interface CodeEditorProps {
  // Outer surface dimensions in px (the framed editor box). v1's editor
  // flex-fills its window; the gallery sample fixes a 260×130 box.
  width?: number;
  height?: number;
  // Source text shown in the surface. Split on "\n" into gutter line numbers +
  // code rows. Empty (or omitted) renders a single empty line.
  content?: string;
  style?: StyleObject;
}

// v1 chrome constants (v1-gallery boot.js `code-editor(s)`).
const FONT_FAMILY = "'VT323', monospace";
const FONT_SIZE = "14px";
// v1 renders inside css/base.css, whose `html, body` set `letter-spacing: 0.03em`
// — an INHERITED property the code-editor box (and its gutter / code rows) pick
// up. The v2 shadow only adopts reset.css (no letter-spacing baseline), so we
// re-declare the 0.03em here to match v1's exact glyph advance / column widths.
const LETTER_SPACING = "0.03em";
const GUTTER_PAD = "6px 6px";
const CODE_PAD = "6px 8px";

export function CodeEditor(props: CodeEditorProps = {}): ElementSpec {
  const width = props.width ?? 220;
  const height = props.height ?? 90;
  const content = props.content ?? "";
  const lines = content.split("\n");

  // Gutter — right-aligned 1-based line numbers, accent-tinted strip with an
  // accent/0.25 right border separating it from the code area.
  const gutter = (
    <Box
      style={{
        flex: "0 0 auto",
        padding: GUTTER_PAD,
        background: "rgb(var(--c-accent) / 0.06)",
        color: "rgb(var(--c-fg) / 0.45)",
        textAlign: "right",
        borderRight: "1px solid rgb(var(--c-accent) / 0.25)",
      }}
    >
      {lines.map((_, i) => (
        <Text style={{ display: "block" }}>{String(i + 1)}</Text>
      ))}
    </Box>
  );

  // Code — the source rows, white-space:pre so leading indentation is kept.
  const code = (
    <Box
      style={{
        flex: "1 1 auto",
        padding: CODE_PAD,
        color: "rgb(var(--c-fg) / 0.9)",
        whiteSpace: "pre",
      }}
    >
      {lines.map((ln) => (
        // Render an explicit non-empty box for blank lines so they keep height
        // (a truly empty inline span would collapse). A zero-width space holds it.
        <Text style={{ display: "block" }}>{ln === "" ? "​" : ln}</Text>
      ))}
    </Box>
  );

  // .cm container — bordered, var(--bg-input) box, VT323/14px, clipped flex row
  // [gutter | code].
  return (
    <Box
      style={{
        boxSizing: "border-box",
        width: `${width}px`,
        height: `${height}px`,
        display: "flex",
        border: "1px solid rgb(var(--c-accent) / 0.4)",
        background: "var(--bg-input)",
        fontFamily: FONT_FAMILY,
        fontSize: FONT_SIZE,
        letterSpacing: LETTER_SPACING,
        overflow: "hidden",
        ...props.style,
      }}
    >
      {gutter}
      {code}
    </Box>
  ) as ElementSpec;
}
