// Box — the workhorse primitive: flex container, drop zone, drag source. Full
// standard event surface + controllerRef. `scrollbar` resolves to scrollbar
// styling at the host (see primitives-impl). `tabIndex`/`draggable`/`role` pass
// through as attrs so a Box can be focusable / a native drag source. Returns an
// inert ElementSpec (see ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
import type { ElementSpec, StyleObject, StandardEventProps, WidgetTree } from "../types.ts";

export interface BoxProps extends StandardEventProps {
  style?: StyleObject;
  class?: string;
  scrollbar?: "slim" | "default" | "none";
  tabIndex?: number;
  draggable?: boolean;
  role?: string;
  children?: WidgetTree;
}

const BOX_ATTRS = ["tabIndex", "draggable", "role", "scrollbar"] as const;

export function Box(props: BoxProps = {}): ElementSpec {
  return buildSpec("div", props as Record<string, unknown>, BOX_ATTRS);
}
