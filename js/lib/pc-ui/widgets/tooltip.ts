// Tooltip widget — a declarative wrapper that attaches hover/focus tooltip text
// to its child (spec §UI primitives: NEVER a native `title=""` — the desktop
// illusion owns its own tooltip chrome).
//
// The widget is inert data: it wraps the child in a Box and carries the tooltip
// text in the spec output via the `data-tooltip` attribute — the same hook the
// system tooltip manager scrapes (a body-mounted floater shown on hover/focus
// of the wrapped element). The manager itself lives system-side (DOM-host
// realm); this widget only declares the association. No native `title`.
//
// Thin composition over Box. Pure data builder, no DOM (lives under
// js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export interface TooltipProps {
  // The tooltip copy shown on hover/focus of the wrapped child.
  text: string;
  // Preferred placement hint for the system tooltip floater.
  placement?: "top" | "bottom" | "left" | "right";
  style?: StyleObject;
  class?: string;
  children?: WidgetTree;
}

export function Tooltip(props: TooltipProps): ElementSpec {
  // `display: contents` keeps the wrapper layout-transparent so it doesn't
  // disturb the child's box (the wrapper exists only to host the tooltip attr +
  // the hover/focus target the manager binds to).
  const spec = Box({
    style: { display: "contents", ...(props.style ?? {}) },
    class: props.class,
    children: props.children,
  });
  // Carry the tooltip text (+ placement) in the spec output. The system tooltip
  // manager reads `data-tooltip` (and the optional placement) off the realized
  // element. Mirrors the post-process attr pattern of Canvas / FileInput.
  spec.attrs = {
    ...(spec.attrs ?? {}),
    "data-tooltip": props.text,
    ...(props.placement ? { "data-tooltip-placement": props.placement } : {}),
  };
  return spec;
}
