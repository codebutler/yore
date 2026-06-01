// DocumentWindow widget — the file-backed editor window chrome (Page / Sheet /
// Text / Paint) re-created in emotion (widget-pixel-parity, Stage 3). The v1
// form is js/document-window.js's titlebar wiring rendered on a `cb-window`
// (js/components/cb-window.js), styled by css/cb-window.css: the scanline
// titlebar, the four 11×11 pixel-art chrome squares, and the
// `.cb-title[data-document-title]` row — icon | label | chevron — sitting on a
// `var(--bg-button)` pill, with the unsaved-changes close-button red tint
// (`cb-window[data-dirty] cb-close`). This widget re-creates THAT exact look,
// token-only colors (rgb(var(--c-fg|c-accent) / α)) + var(--cursor-*) — NO
// `.cb-*` / `px-*` class hooks, no v1 CSS adoption — so its v2 shot pixel-matches
// the v1 shot.
//
// Geometry distilled from the v1 sources + the captured v1 shot
// (scripts/visual/widget-parity/v1/document-window.png — a 240×140 cb-window
// centered in the 280×180 cell with the gallery stage's 6px pad):
//
//   FRAME  (cb-window, css/cb-window.css:2-21)
//     • border 1px solid rgb(var(--c-accent) / 0.55); the bottom edge is owned
//       by the body (border-bottom-width:0 on the frame + a 1px accent/0.55
//       line at the body's bottom via ::after — replicated as the body's own
//       border-bottom). NO border-radius (square OS-9 corners).
//     • background var(--bg-window), box-shadow 2px 2px 0 rgb(var(--c-accent) / 0.2)
//     • overflow hidden
//
//   TITLEBAR  (cb-titlebar, css/cb-window.css:94-136)
//     • height 20px, position relative, padding 0 6px, border-bottom 1px solid
//       rgb(var(--c-accent) / 0.55)
//     • repeating-linear-gradient scanline (transparent 0-1px, accent/0.25
//       1-2px) — NOT a flat accent wash
//     • the four chrome squares are ABSOLUTE-positioned (the title flex-centers
//       between them): close left:6px, minimize left:20px, maximize left:34px,
//       collapse right:6px. Each 11×11 via titlebarButtonRecipe.
//     • dirty windows tint the close square red (recipe variant "dirty").
//
//   TITLE  (.cb-title[data-document-title], css/cb-window.css:395-462)
//     • inline-flex, align-items center, gap 4px, text-transform none (filenames
//       render as-typed — the OS-9 uppercase only applies to non-document
//       windows), VT323 16px, letter-spacing 0.05em, color rgb(var(--c-fg) /
//       0.75), background var(--bg-button), height 18px / line-height 18px,
//       padding 0 10px
//     • .cb-title-icon: 12×12 masked-SVG glyph in the title color (currentColor).
//       NOTE: the v1 gallery passes `px-file`, which has NO --icon registered in
//       css/icons.css → the empty mask renders the FULL currentColor rectangle,
//       i.e. a solid 12×12 square. The captured v1 target IS that solid square,
//       so the widget's default fileIcon renders a solid square (a glyph mask can
//       be supplied via `fileIconMask` for real document apps).
//     • .cb-title-chevron: the "▾" character, font-size 12px, line-height 1,
//       color rgb(var(--c-fg) / 0.6)
//
//   BODY  (cb-body + .cb-body-inner, css/cb-window.css:29-34, 526-528 + the v1
//   gallery's body wrapper boot.js:939)
//     • the gallery renders the body as a single inner div, padding 10px 12px,
//       color rgb(var(--c-fg) / 0.85). Replicated verbatim; the body region also
//       carries the window's bottom 1px accent edge (cb-body::after).
//
//   RESIZE HANDLE  (cb-resize, css/cb-window.css:561-573)
//     • 10×10 at bottom-right, the diagonal-hatch SVG (accent stroke 0.6).
//       Replicated as an inline data-URI background, matching the v1 light-theme
//       stroke (#284870 @ 0.6).
//
// API (mirrors the manifest sample { fileIcon, title, dirty, width, height,
// body }):
//   DocumentWindow({ fileIcon: "file", title: "Draft", dirty: true,
//                    width: 240, height: 140, body: "Document body." })
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/). Authored in JSX — the
// custom inert-spec jsx-runtime routes `<Box>`/`<Text>` through the SAME widget
// functions a direct call used, so the emitted spec is identical.
import { Box } from "../primitives.ts";
import { Text } from "../primitives.ts";
import { titlebarButtonRecipe } from "../recipes/document-window.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

const ROOT_ATTR = "data-document-window";

export interface DocumentWindowProps {
  // The titlebar filename label. Rendered as-typed (text-transform:none) —
  // document titles are user-controlled filenames, not shouted OS-9 labels.
  title?: string;
  // Body content — plain text or a rich node/tree.
  body?: WidgetTree;
  // The document file-icon glyph. Optional masked-SVG url for real apps; when
  // omitted the icon renders as a solid 12×12 square (the v1 gallery's px-file
  // fallback — see header). Pass a `url(...)` mask via `fileIconMask`.
  fileIcon?: string;
  // Optional masked-SVG url (e.g. "url(/img/icons/pixelarticons/file-text.svg)")
  // for the title file glyph. When set the glyph is masked in the title color;
  // when omitted the glyph is a solid square (matching the v1 capture target).
  fileIconMask?: string;
  // Unsaved-changes flag — tints the close square red (cb-window[data-dirty]).
  dirty?: boolean;
  // Frame content box dimensions (px). Defaults to the manifest sample 240×140.
  width?: number;
  height?: number;
  style?: StyleObject;
}

// Titlebar scanline texture (1px accent/0.25 stripes over transparent) — the
// OS-9 cb-titlebar background.
const TITLEBAR_SCANLINE =
  "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px)";

// .cb-title-icon — 12×12 document glyph. Solid square (empty mask fallback) by
// default; masked-SVG when a url is supplied.
function titleIcon(mask?: string): ElementSpec {
  const base: StyleObject = {
    width: "12px",
    height: "12px",
    flex: "0 0 auto",
    background: "rgb(var(--c-fg) / 0.75)",
  };
  if (mask) {
    const m = `${mask} center / contain no-repeat`;
    base.mask = m;
    base.WebkitMask = m;
  }
  return <Box style={base} />;
}

export function DocumentWindow(props: DocumentWindowProps = {}): ElementSpec {
  const width = props.width ?? 240;
  const height = props.height ?? 140;
  const dirty = !!props.dirty;

  // ── Chrome squares — absolute-positioned; glyphs are hover-only in v1, so
  // omitted at rest (matches the capture). ─────────────────────────────────────
  const square = (variant: "default" | "dirty", pos: StyleObject): ElementSpec => (
    <Box style={{ ...titlebarButtonRecipe({ variant }), position: "absolute", top: "50%", transform: "translateY(-50%)", ...pos }} />
  );

  const closeBtn = square(dirty ? "dirty" : "default", { left: "6px" });
  const minBtn = square("default", { left: "20px" });
  const maxBtn = square("default", { left: "34px" });
  const collapseBtn = square("default", { right: "6px" });

  // ── Title pill — icon | label | chevron on a bg-button chip, flex-centered. ──
  const titleChildren: WidgetTree[] = [
    titleIcon(props.fileIconMask),
    <Text
      style={{
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        minWidth: "0",
      }}
    >
      {props.title ?? ""}
    </Text>,
    <Text
      style={{
        flex: "0 0 auto",
        fontSize: "12px",
        lineHeight: "1",
        color: "rgb(var(--c-fg) / 0.6)",
        textTransform: "none",
      }}
    >
      {"▾"}
    </Text>,
  ];

  const titlePill = (
    <Box
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        maxWidth: "calc(100% - 100px)",
        boxSizing: "border-box",
        height: "18px",
        lineHeight: "18px",
        padding: "0 10px",
        fontFamily: '"VT323", monospace',
        fontSize: "16px",
        letterSpacing: "0.05em",
        textTransform: "none",
        color: "rgb(var(--c-fg) / 0.75)",
        background: "var(--bg-button)",
        cursor: "var(--cursor-pointer)",
      }}
    >
      {titleChildren}
    </Box>
  );

  // ── Titlebar: scanline + absolute chrome squares + flex-centered title. ──────
  const titlebar = (
    <Box
      style={{
        position: "relative",
        flex: "0 0 auto",
        height: "20px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "0 6px",
        boxSizing: "border-box",
        borderBottom: "1px solid rgb(var(--c-accent) / 0.55)",
        background: TITLEBAR_SCANLINE,
      }}
    >
      {[closeBtn, minBtn, maxBtn, collapseBtn, titlePill]}
    </Box>
  );

  // ── Body region: the inner content + the window's bottom 1px accent edge
  // (v1's cb-body::after line, replicated as the region's border-bottom). The
  // resize handle pins to the region's bottom-right (cb-resize). ───────────────
  const bodyInner = (
    <Box
      style={{
        flex: "1 1 auto",
        minHeight: "0",
        padding: "10px 12px",
        // The v1 gallery body inherits the desktop default cascade (css/base.css
        // html,body): VT323 14px / letter-spacing 0.03em — NOT the 16px titlebar
        // font — with the color overridden to fg/0.85.
        fontFamily: '"VT323", monospace',
        fontSize: "14px",
        letterSpacing: "0.03em",
        color: "rgb(var(--c-fg) / 0.85)",
      }}
    >
      {props.body ?? ""}
    </Box>
  );

  const resizeHandle = (
    <Box
      style={{
        position: "absolute",
        bottom: "0",
        right: "0",
        width: "10px",
        height: "10px",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        backgroundImage:
          "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>\")",
        cursor: "var(--cursor-nwse-resize)",
      }}
    />
  );

  const bodyRegion = (
    <Box
      style={{
        position: "relative",
        flex: "1 1 auto",
        minHeight: "0",
        display: "flex",
        flexDirection: "column",
        borderBottom: "1px solid rgb(var(--c-accent) / 0.55)",
      }}
    >
      {[bodyInner, resizeHandle]}
    </Box>
  );

  // ── Window frame ─────────────────────────────────────────────────────────────
  const frame = (
    <Box
      style={{
        width: `${width}px`,
        height: `${height}px`,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-window)",
        border: "1px solid rgb(var(--c-accent) / 0.55)",
        // The frame's bottom edge is owned by the body region, so no bottom border
        // here — matching v1's border-bottom-width:0.
        borderBottom: "0",
        boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
        overflow: "hidden",
        textAlign: "left",
        ...(props.style ?? {}),
      }}
    >
      {[titlebar, bodyRegion]}
    </Box>
  );

  // The v1 gallery stage centers the window in its cell (flex center + 6px pad);
  // the v2 cell does NOT, so the widget root replicates that placement. The
  // [data-document-window] hook lives on the root (stamped after build — the
  // Dialog/ColorPicker idiom).
  const root = (
    <Box
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "6px",
        boxSizing: "border-box",
      }}
    >
      {frame}
    </Box>
  ) as ElementSpec;
  root.attrs = { ...(root.attrs ?? {}), [ROOT_ATTR]: "" };
  return root;
}
