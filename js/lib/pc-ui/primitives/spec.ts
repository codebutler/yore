// Shared inert-spec builder for the primitive surface (one primitive per sibling
// file: box.ts, text.ts, …). The primitives run HOST-SIDE (pc-ui is
// host-instantiated and shared into the app compartment via the SES module map),
// but each returns INERT spec DATA — never a DOM node.
//
// CRITICAL SANDBOX INVARIANT: a returned host DOM node would carry
// `.ownerDocument.defaultView` = the host `window`, handing any app that imports
// a single primitive a full escape out of the SES compartment. So a primitive is
// a pure data builder: it returns an `ElementSpec`
// ({ _pcui:"el", tag, style, class, attrs, on, controllerRef, children }). The
// host renderer (`realize()` in pc-ui-dom/renderer.ts) is the ONE place specs
// become DOM, and it resolves `style:{}` host-side at render. The per-backend
// IMPLEMENTATION (the actual <input ref=...> + native event wiring) lives in
// pc-ui-dom/primitives-impl.ts, the DOM-host realm.
//
// This module imports only TYPES (erased at transpile) — it is pure,
// backend-agnostic data with no DOM/network value references.
import type {
  ElementSpec,
  StyleObject,
  BoxController,
  EventHandler,
  WidgetTree,
} from "../types.ts";

// ── Event-prop → projected `on` map ──────────────────────────────────────────
// Maps the camelCase prop name apps write (onPointerDown) to the lowercase event
// key the renderer wires a native listener for (pointerdown). Drag props map to
// the dragstart/dragover/drop keys; the host impl projects the native
// DataTransfer into a DragPayload before calling them.
export const EVENT_PROP_TO_KEY: Record<string, string> = {
  onClick: "click",
  onDoubleClick: "dblclick",
  onContextMenu: "contextmenu",
  onPointerDown: "pointerdown",
  onPointerMove: "pointermove",
  onPointerUp: "pointerup",
  onPointerCancel: "pointercancel",
  onPointerEnter: "pointerenter",
  onPointerLeave: "pointerleave",
  onLostPointerCapture: "lostpointercapture",
  onWheel: "wheel",
  onDragStart: "dragstart",
  onDragOver: "dragover",
  onDrop: "drop",
  onKeyDown: "keydown",
  onKeyUp: "keyup",
  onFocus: "focus",
  onBlur: "blur",
  // Form value changes (Input/TextArea/Checkbox/Radio/Range/NativeSelect).
  onChange: "change",
  onInput: "input",
};

// Pick the `data-*` / `aria-*` keys present on a component primitive's props so
// they can be spread onto its inner intrinsic element — the JSX rest-key path
// then forwards them into the emitted spec's `attrs`. Lets a widget set selector
// hooks / accessibility attrs directly on JSX (`<Box data-active="">`) instead of
// mutating `spec.attrs` after building. `undefined` values are dropped (so a
// conditional `data-active={on ? "" : undefined}` omits the attr when off).
export function dataAriaAttrs(props: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const bag = props as Record<string, unknown>;
  for (const k of Object.keys(bag)) {
    if ((k.startsWith("data-") || k.startsWith("aria-")) && bag[k] !== undefined) {
      out[k] = bag[k];
    }
  }
  return out;
}

function collectEvents(props: Record<string, unknown>): Record<string, EventHandler> | undefined {
  const on: Record<string, EventHandler> = {};
  for (const [prop, key] of Object.entries(EVENT_PROP_TO_KEY)) {
    const handler = props[prop];
    if (typeof handler === "function") on[key] = handler as EventHandler;
  }
  return Object.keys(on).length ? on : undefined;
}

// Build the inert ElementSpec. `attrKeys` lists which props become native
// attributes/properties on the realized element (passed through `attrs`).
export function buildSpec(
  tag: string,
  props: Record<string, unknown>,
  attrKeys: readonly string[] = [],
): ElementSpec {
  const attrs: Record<string, unknown> = {};
  for (const k of attrKeys) {
    if (props[k] !== undefined) attrs[k] = props[k];
  }
  const controllerRef = props.controllerRef as ((c: BoxController) => void) | undefined;
  return {
    _pcui: "el",
    tag,
    style: props.style as StyleObject | undefined,
    class: props.class as string | undefined,
    attrs: Object.keys(attrs).length ? attrs : undefined,
    on: collectEvents(props),
    controllerRef: typeof controllerRef === "function" ? controllerRef : undefined,
    children: props.children as WidgetTree | undefined,
  };
}
