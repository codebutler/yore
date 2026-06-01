// Dialog widget — the system alert / confirm / custom dialog chrome
// (widget-pixel-parity, Stage 3). The v1 form is js/dialog.js
// (alertDialog/confirmDialog/customDialog) rendered as a `cb-window.cb-dialog`,
// styled by css/cb-window.css (the window frame + scanline titlebar + cb-close
// square + centered uppercase `.cb-title` pill) and css/cb-dialog.css (the
// `.cb-dialog-body` + `.cb-dialog-buttons` action row). This widget re-creates
// THAT exact look in emotion (token-only colors, var(--cursor-*)) so its v2 shot
// pixel-matches v1's — NO `.cb-*` / `px-*` class hooks, no v1 CSS adoption.
//
// Geometry distilled from the v1 sources + the captured v1 shot
// (scripts/visual/widget-parity/v1/dialog.png, dialog box ≈ 290×139 centered in
// the 300×160 cell with the gallery's 6px stage padding):
//
//   FRAME  (cb-window, css/cb-window.css:2-21)
//     • border 1px solid rgb(var(--c-accent) / 0.55), bottom edge owned by the
//       body (border-bottom-width:0 on the frame, a 1px accent/0.55 line at the
//       body's bottom via ::after — replicated as the body's own border-bottom)
//     • background var(--bg-window), box-shadow 2px 2px 0 rgb(var(--c-accent) / 0.2)
//     • overflow hidden
//     • shrink-to-fit, clamped min-width 280px / max-width 440px (cb-dialog.css:14-18)
//
//   TITLEBAR  (cb-titlebar, css/cb-window.css:94-113)
//     • height 20px, flex centered, border-bottom 1px solid rgb(var(--c-accent) / 0.55)
//     • repeating-linear-gradient scanline (accent/0.25 1px stripes) — NOT a flat
//       accent wash; the title text sits on a separate bg-button pill
//     • cb-close square pinned left:6px (css/cb-window.css:125-127, 261-274):
//       11×11, border 1px solid rgb(var(--c-fg) / 0.7), background var(--bg-button)
//       (the X glyph is hover-only → omitted at rest, matching the shot)
//     • .cb-title pill (css/cb-window.css:395-412): VT323 16px, letter-spacing
//       0.05em, UPPERCASE, padding 0 10px, height 18px / line-height 18px, color
//       rgb(var(--c-fg) / 0.75), background var(--bg-button)
//
//   BODY  (.cb-dialog-body, css/cb-dialog.css:55-60)
//     • padding 16px 16px 18px, font-size 17px, line-height 1.3, white-space pre-wrap
//
//   ACTION ROW  (.cb-dialog-buttons = .cb-actions + override, base.css:307-313 +
//     cb-dialog.css:64-67)
//     • flex, justify-content flex-end, align-items center, gap 8px,
//       padding 0 12px 12px
//     • buttons: dialogButtonRecipe (recipes/dialog.ts) — default / primary / danger
//
// API (mirrors the manifest sample { title, message, buttons }):
//   Dialog({ title: "Confirm", message: "Delete this?",
//            buttons: [{ label: "Cancel" }, { label: "Delete", kind: "danger" }] })
//
// `body` overrides `message` for custom dialogs (a node/tree instead of plain
// text). Each button's `onClick` fires on press. Pure data builder, no DOM
// (lives under js/lib/pc-ui/).
//
// Authored in JSX (spec line 187): `<Box>` routes through the jsx-runtime to the
// SAME Box primitive a direct call used (same tag/attr allowlist), so the emitted
// inert ElementSpec is identical to the prior function-composition form.
import { Box } from "../primitives.ts";
import { dialogButtonRecipe } from "../recipes/dialog.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

const ROOT_ATTR = "data-dialog";

export type DialogButtonKind = "default" | "primary" | "danger";

export interface DialogButton {
  label: string;
  // `kind` selects the action-row button look; default is the plain Cancel/OK
  // button. "primary" = the accent-tinted default action; "danger" = the alert-
  // red destructive action.
  kind?: DialogButtonKind;
  onClick?: (e: MouseEvent) => void;
}

export interface DialogProps {
  // The titlebar label. v1 uppercases it for the OS-9 chrome aesthetic, so the
  // widget does too — pass natural case.
  title?: string;
  // Plain-text body (the alert/confirm message). `body` overrides this.
  message?: string;
  // Rich body content (custom dialog) — replaces `message` when set.
  body?: WidgetTree;
  // The action-row buttons, left→right (right-aligned in the row).
  buttons?: DialogButton[];
  // Optional fixed content width (px). Defaults to 288 — the captured v1 box
  // width (300px cell − 2×6px gallery stage padding).
  width?: number;
  style?: StyleObject;
}

// .cb-title pill — the centered uppercase label sitting on a bg-button chip.
const TITLE_STYLE: StyleObject = {
  fontFamily: '"VT323", monospace',
  fontSize: "16px",
  letterSpacing: "0.05em",
  textTransform: "uppercase",
  padding: "0 10px",
  height: "18px",
  lineHeight: "18px",
  color: "rgb(var(--c-fg) / 0.75)",
  background: "var(--bg-button)",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  maxWidth: "calc(100% - 100px)",
};

// cb-close square — the empty 11×11 box at the titlebar's left (glyph is hover-
// only in v1, so omitted at rest).
const CLOSE_STYLE: StyleObject = {
  position: "absolute",
  left: "6px",
  top: "50%",
  transform: "translateY(-50%)",
  width: "11px",
  height: "11px",
  boxSizing: "border-box",
  border: "1px solid rgb(var(--c-fg) / 0.7)",
  background: "var(--bg-button)",
  cursor: "var(--cursor-pointer)",
};

const BODY_STYLE: StyleObject = {
  padding: "16px 16px 18px",
  fontSize: "17px",
  lineHeight: "1.3",
  whiteSpace: "pre-wrap",
  // v1's `.cb-dialog-body` sets NO color and NO letter-spacing
  // (css/cb-dialog.css:55-60); it inherits both from `html, body` (css/base.css):
  // `color: rgb(var(--c-fg) / 0.9)` and `letter-spacing: 0.03em`. v2's shadow root
  // doesn't carry that body cascade, so the widget restates both.
  color: "rgb(var(--c-fg) / 0.9)",
  // CSS `letter-spacing` INHERITS as a computed absolute length, not the raw
  // `em` — so v1's body inherits 0.03em RESOLVED AT THE 14px `html, body`
  // font-size (= 0.42px), NOT re-evaluated at this rule's 17px. Restating the
  // raw `0.03em` here resolves it against 17px (= 0.51px), tracking every glyph
  // ~0.1px wider per gap; that cumulative rightward drift lands each glyph at a
  // sub-pixel x, so no column reaches full coverage and the whole message reads
  // ~6% lighter than v1's pixel-snapped text. Bake the inherited computed length
  // (14px × 0.03 = 0.42px) so the tracking — and the glyph rasterization —
  // matches v1 exactly.
  letterSpacing: "0.42px",
  fontFamily: '"VT323", monospace',
};

export function Dialog(props: DialogProps = {}): ElementSpec {
  const width = props.width ?? 288;
  const buttons = props.buttons ?? [];

  // ── Body: message text (or custom node) ──────────────────────────────────────
  const bodyContent: WidgetTree = props.body != null ? props.body : (props.message ?? "");

  // The widget root IS the window frame. The gallery Cell (and v1's `.wstage`)
  // already centers the dialog with a 6px stage padding, so the frame must NOT
  // add its own centering wrapper — a second padding layer shrinks + offsets the
  // frame off the v1 box (it lands at the min-width clamp, 4px right of v1).
  // At 288px the frame fills the cell's inner width (300px cell − 2×6px stage
  // pad) exactly, matching v1's measured 288px box (left border x=6 → right
  // border x=293, + the 2px accent shadow).
  const root = (
    // ── Window frame → titlebar / body region ───────────────────────────────
    <Box
      style={{
        width: `${width}px`,
        // Real-chrome clamp (cb-dialog.css min-width 280 / max-width 440); inert
        // at the fixed gallery width but kept for callers that omit `width`.
        minWidth: "280px",
        maxWidth: "440px",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-window)",
        border: "1px solid rgb(var(--c-accent) / 0.55)",
        // The frame's bottom edge is owned by the body region (below), so no
        // bottom border here — matching v1's border-bottom-width:0.
        borderBottom: "0",
        boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
        overflow: "hidden",
        textAlign: "left",
        ...props.style,
      }}
    >
      {/* ── Titlebar: scanline texture + cb-close square + centered title pill ── */}
      <Box
        style={{
          position: "relative",
          height: "20px",
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "0 6px",
          boxSizing: "border-box",
          borderBottom: "1px solid rgb(var(--c-accent) / 0.55)",
          // The OS-9 scanline texture (1px accent/0.25 stripes over transparent).
          background:
            "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px)",
        }}
      >
        <Box style={CLOSE_STYLE} />
        <Box style={TITLE_STYLE}>{props.title ?? ""}</Box>
      </Box>

      {/* ── Body region: owns the window's bottom 1px accent edge (v1's cb-body
          ::after line). The frame itself carries no bottom border.

          The accent edge is an ABSOLUTELY-POSITIONED 1px overlay (the
          `::after` Box below), NOT a `border-bottom` on this region. v1 renders
          it as `cb-body::after { position: absolute; bottom: 0; height: 1px }`
          (css/cb-window.css:59-67) precisely so it consumes ZERO layout height.
          A real `border-bottom` here adds a 1px layout row beneath the action
          row's 12px bottom padding; because the frame is shrink-to-fit, that
          extra row pushed the whole button block UP 1px (button top y=110 vs
          v1's y=111), tracking the button labels' glyph AA off by a row. The
          overlay restores v1's pixel-identical button-block placement. ─────── */}
      <Box
        style={{
          position: "relative",
          flex: "1 1 auto",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* ── Body: message text (or custom node) ─────────────────────────── */}
        <Box style={BODY_STYLE}>{bodyContent}</Box>

        {/* ── Action row: right-aligned buttons via the dialog-button recipe ─ */}
        <Box
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: "8px",
            padding: "0 12px 12px",
          }}
        >
          {buttons.map((b) => (
            <Box
              role="button"
              tabIndex={0}
              style={dialogButtonRecipe({ variant: b.kind ?? "default" })}
              onClick={b.onClick}
            >
              {b.label}
            </Box>
          ))}
        </Box>

        {/* v1's cb-body::after — the 1px accent bottom edge as a zero-height
            overlay (see the body-region note above). */}
        <Box
          style={{
            position: "absolute",
            left: "0",
            right: "0",
            bottom: "0",
            height: "1px",
            background: "rgb(var(--c-accent) / 0.55)",
          }}
        />
      </Box>
    </Box>
  ) as ElementSpec;

  // The [data-dialog] hook lives on the root (the Box builder only carries
  // BOX_ATTRS, so it's stamped after build — the ColorPicker/Sidebar idiom).
  root.attrs = { ...root.attrs, [ROOT_ATTR]: "" };
  return root;
}
