// CodeEditorSurface — the STATIC chrome representation of the code editor, used
// ONLY by the widget-gallery parity diff. The real CodeEditor (pc-ui) mounts a
// live CodeMirror 6 EditorView, which the pixel-diff tool can't render apples-to-
// apples (async mount + token colors out of scope), so the gallery renders this
// static gutter + code-rows stand-in instead — the same representation v1's
// gallery uses (scripts/visual/widgets/v1-gallery/boot.js `code-editor`).
//
// matchTarget = CHROME-ONLY: the framed container + the gutter / line typography
// that frames the editor. v1's canonical source is `createCodeEditor` + its
// `baseTheme` (legacy/code-editor.js). Emotion-only, token colors only; the v1
// chrome is RE-CREATED here, not imported. Pure inert-spec builder, no DOM.
import { Box, Text } from "pc-ui";
import type { ElementSpec, StyleObject } from "pc-ui";

export interface CodeEditorSurfaceProps {
  // Outer surface dimensions in px (the framed editor box). v1's editor
  // flex-fills its window; the gallery sample fixes a 220×90 box.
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

export function CodeEditorSurface(props: CodeEditorSurfaceProps = {}): ElementSpec {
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
  );
}
