// Box — the workhorse primitive: flex container, drop zone, drag source. Full
// standard event surface + controllerRef. `scrollbar` resolves to scrollbar
// styling at the host (see primitives-impl). `tabIndex`/`draggable`/`role` pass
// through as attrs so a Box can be focusable / a native drag source. Returns an
// inert ElementSpec (see ./spec.ts for the sandbox invariant).
import type { ElementSpec, StyleObject, StandardEventProps, WidgetTree } from "../types.ts";
import { dataAriaAttrs } from "./spec.ts";

export interface BoxProps extends StandardEventProps {
  style?: StyleObject;
  class?: string;
  scrollbar?: "slim" | "default" | "none";
  tabIndex?: number;
  draggable?: boolean;
  role?: string;
  children?: WidgetTree;
  /** `data-*` selector hooks set directly on JSX, forwarded to the element's attrs. */
  [key: `data-${string}`]: string | undefined;
  /** `aria-*` accessibility attributes set directly on JSX, forwarded to the element's attrs. */
  [key: `aria-${string}`]: string | undefined;
}

export function Box(props: BoxProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("div"), same attr allowlist
  // (tabIndex/draggable/role/scrollbar become attrs; everything else is style/
  // class/controllerRef/children/events), so the emitted spec is identical.
  // data-*/aria-* keys present on props are spread onto the intrinsic so the JSX
  // rest-key path forwards them into attrs (e.g. `<Box data-toolbar="">`).
  return (
    <div
      {...dataAriaAttrs(props)}
      tabIndex={props.tabIndex}
      draggable={props.draggable}
      role={props.role}
      scrollbar={props.scrollbar}
      style={props.style}
      class={props.class}
      controllerRef={props.controllerRef}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
      onContextMenu={props.onContextMenu}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onPointerCancel={props.onPointerCancel}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      onLostPointerCapture={props.onLostPointerCapture}
      onWheel={props.onWheel}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onDragOver={props.onDragOver}
      onDragLeave={props.onDragLeave}
      onDrop={props.onDrop}
      onKeyDown={props.onKeyDown}
      onKeyUp={props.onKeyUp}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
    >
      {props.children}
    </div>
  );
}
