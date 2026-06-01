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

export interface TooltipProps {
  // The tooltip copy shown on hover/focus of the wrapped child.
  text: string;
  // Preferred placement hint. Forward-looking: the current system manager
  // auto-positions (above, flipping below near the top edge) and does not yet
  // honor an explicit placement — carried so callers can express intent now.
  placement?: "top" | "bottom" | "left" | "right";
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
  const spec = Box({
    style: { display: "inline-flex", ...(props.style ?? {}) },
    class: props.class,
    children: props.children,
  });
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
