// Tooltip widget — a declarative wrapper that attaches hover/focus tooltip text
// to its child (spec §UI primitives: NEVER a native `title=""` — the desktop
// illusion owns its own tooltip chrome).
//
// The widget is inert data: it wraps the child in a Box and carries the tooltip
// text on the typed host channel (`spec.host.tooltip`). The DOM impl
// (primitives-impl.ts) wires it via the system tooltip manager's PER-ELEMENT API
// — `tooltip(el, text)` from js/tooltip.js — which attaches the hover/focus
// listeners DIRECTLY to the realized wrapper element.
//
// Why NOT the old `data-tooltip` attribute: that hook is read by the manager's
// GLOBAL document-level pointerover delegate (`installTooltipManager`), which
// cannot see into an app's per-window shadow root — events retarget to the
// shadow host, so `e.target.closest("[data-tooltip]")` never matches the
// in-shadow element. pc-ui-dom apps render entirely inside such a shadow root,
// so the attribute path was a SILENT no-op for every app tooltip. The
// per-element API is the documented cross-shadow-boundary path (same fix the
// vanilla apps use — slide/author.js, sheet/index.js — via tooltip(el, …)). The
// manager lives system-side (DOM-host realm); this widget only declares the
// association. No native `title`.
//
// Thin composition over Box. Pure data builder, no DOM (lives under
// js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// ── v1 PIXEL SOURCE ────────────────────────────────────────────────────────
// The visible bubble chrome is a faithful re-creation of v1's `.cb-tooltip`
// (css/cb-taskbar.css:369-403) — the single shared <div> the system manager
// positions over a hovered target. Resolved EXACTLY from v1:
//   position: fixed (the manager places it viewport-anchored)
//   padding: 3px 8px
//   border: 1px solid rgb(var(--c-accent) / 0.6)
//   background: var(--bg-window)
//   box-shadow: 1px 1px 0 rgb(var(--c-accent) / 0.25)
//   font: "VT323", monospace / 12px / letter-spacing 0.02em
//   color: rgb(var(--c-fg) / 0.95)
//   max-width: 280px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis
//   pointer-events: none
// The .open state (the visible end of the fade-in) is opacity:1 / translateY(0),
// i.e. the fully-placed bubble — so the static render carries no transform.
// No border-radius (v1 has none). No arrow/pointer (v1 has none — do not invent).
//
// Exported as a standalone builder so callers (and the widget gallery's
// `forceVisible` sample) render the REAL bubble chrome instead of hand-rolling a
// look-alike that drifts off the v1 pixels.
export const TOOLTIP_BUBBLE_STYLE: StyleObject = {
  display: "inline-block",
  padding: "3px 8px",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  background: "var(--bg-window)",
  boxShadow: "1px 1px 0 rgb(var(--c-accent) / 0.25)",
  fontFamily: '"VT323", monospace',
  fontSize: "12px",
  letterSpacing: "0.02em",
  color: "rgb(var(--c-fg) / 0.95)",
  maxWidth: "280px",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  pointerEvents: "none",
};

export interface TooltipBubbleProps {
  // The copy shown inside the bubble.
  text: string;
  style?: StyleObject;
  class?: string;
}

// The bare visible bubble — v1 `.cb-tooltip.open` chrome, as a static box. The
// running tooltip manager owns this surface at runtime (positioned `fixed` over
// the target); this builder reproduces its computed look for static contexts
// (the gallery's forced-visible sample, docs/specimens).
export function TooltipBubble(props: TooltipBubbleProps): ElementSpec {
  // JSX delegates to the same Box() call as before — identical tag/style/class/
  // children, so the emitted spec is unchanged.
  return (
    <Box class={props.class} style={{ ...TOOLTIP_BUBBLE_STYLE, ...(props.style ?? {}) }}>
      {props.text}
    </Box>
  ) as ElementSpec;
}

export interface TooltipProps {
  // The tooltip copy shown on hover/focus of the wrapped child.
  text: string;
  // Preferred placement hint. Forward-looking: the current system manager
  // auto-positions (above, flipping below near the top edge) and does not yet
  // honor an explicit placement — carried so callers can express intent now.
  placement?: "top" | "bottom" | "left" | "right";
  // Render the bubble STATICALLY above the anchor (no hover needed). The live
  // floater is positioned `fixed` by the system manager and can't be captured in
  // a static specimen, so the gallery freezes the same chrome here for the pixel
  // match. The bubble is layout-transparent (absolutely positioned, centered
  // above, pointer-events:none) so it doesn't shift the wrapped child.
  forceVisible?: boolean;
  style?: StyleObject;
  class?: string;
  children?: WidgetTree;
}

export function Tooltip(props: TooltipProps): ElementSpec {
  // `inline-flex` makes the wrapper hug its child while still producing a REAL
  // layout box — required because the per-element tooltip API binds pointer
  // listeners to this element and measures its getBoundingClientRect() to place
  // the floater. (`display: contents`, the obvious "layout-transparent" choice,
  // generates NO box, so it would receive no pointer events and measure as a
  // zero rect — the tooltip would attach but never show.)
  //
  // When `forceVisible`, the wrapper becomes the positioning context for a
  // statically-rendered bubble pinned above the child (matching the manager's
  // default placement: centered, 6px gap above — GAP_PX in js/tooltip.js).
  const wrapStyle: StyleObject = props.forceVisible
    ? { display: "inline-flex", position: "relative", ...(props.style ?? {}) }
    : { display: "inline-flex", ...(props.style ?? {}) };

  const bubble: ElementSpec | null = props.forceVisible
    ? TooltipBubble({
        text: props.text,
        style: {
          position: "absolute",
          left: "50%",
          bottom: "100%",
          // 6px gap above the anchor — GAP_PX in the v1 manager.
          marginBottom: "6px",
          transform: "translateX(-50%)",
          // Above app chrome, below modals — mirrors v1 z-index:1100.
          zIndex: "1100",
        },
      })
    : null;

  const children: WidgetTree = bubble
    ? [bubble, ...(props.children == null ? [] : [props.children as ElementSpec])]
    : props.children;

  // JSX delegates to the same Box() call — passing the precomputed `children`
  // (a single ElementSpec passes through by identity, an array stays an array),
  // so the emitted spec.children is byte-for-byte what the function form built.
  const spec = (
    <Box style={wrapStyle} class={props.class}>
      {children}
    </Box>
  ) as ElementSpec;
  // Carry the tooltip text (+ placement) on the typed host channel — NOT a DOM
  // attribute. The DOM impl reads spec.host.tooltip and wires the per-element
  // manager API on the realized element. Mirrors the host-channel pattern of
  // Canvas (draw) / FileInput (onPick) / NativeSelect (options).
  spec.host = {
    ...(spec.host ?? {}),
    tooltip: { text: props.text, ...(props.placement ? { placement: props.placement } : {}) },
  };
  return spec;
}
