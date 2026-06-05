// RichTextSurface — the STATIC chrome representation of the RichTextEditor, used
// ONLY by the widget-gallery parity diff. The real RichTextEditor (pc-ui) wires a
// live contenteditable + execCommand whose typed content the pixel-diff can't
// compare apples-to-apples, so the gallery renders this framed box instead — the
// same representation v1's gallery uses (scripts/visual/widgets/v1-gallery/boot.js
// `rich-text-editor`). Emotion-only, token colors only. Pure inert-spec builder.
//
// matchTarget = CHROME-ONLY: the framed editing box (border, background,
// padding, typography) — NOT Page's window-filling editor chrome.
import type { ElementSpec, StyleObject, WidgetTree } from "pc-ui";

export interface RichTextSurfaceProps {
  width?: number;
  height?: number;
  content?: string;
  readOnly?: boolean;
  style?: StyleObject;
}

const FONT_FAMILY = "'Cairo', sans-serif";
// v1 renders inside css/base.css (html,body: 14px / 0.03em letter-spacing —
// inherited). The v2 shadow adopts only reset.css, so re-declare both to match
// v1's exact glyph metrics.
const FONT_SIZE = "14px";
const LETTER_SPACING = "0.03em";
const PADDING = "8px";

export function RichTextSurface(props: RichTextSurfaceProps = {}): ElementSpec {
  const width = props.width ?? 220;
  const height = props.height ?? 90;
  const readOnly = props.readOnly === true;
  const content = props.content ?? "";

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

  // Empty content stays undefined (not "") so the renderer leaves the surface
  // truly empty rather than realizing a stray empty text node.
  const children: WidgetTree | undefined = content === "" ? undefined : content;

  return (
    <div contenteditable={readOnly ? "false" : "true"} spellcheck="false" style={style}>
      {children}
    </div>
  );
}
