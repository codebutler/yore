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
  onDragEnd: "dragend",
  onDragOver: "dragover",
  onDragLeave: "dragleave",
  onDrop: "drop",
  onKeyDown: "keydown",
  onKeyUp: "keyup",
  onFocus: "focus",
  onBlur: "blur",
  // Form value changes (Input/TextArea/Checkbox/Radio/Range/NativeSelect).
  onChange: "change",
  onInput: "input",
};

// The known structural keys that buildSpec extracts from a props bag.  Typed
// explicitly so buildSpec can read them without casting `unknown` field values.
interface KnownSpecProps {
  style?: StyleObject;
  class?: string;
  controllerRef?: (c: BoxController) => void;
  children?: WidgetTree;
}

// The full props type buildSpec accepts: the known structural keys above plus
// an open bag for arbitrary native attrs and event handlers.
type SpecProps = KnownSpecProps & Record<string, unknown>;

// Pick the `data-*` / `aria-*` keys present on a component primitive's props so
// they can be spread onto its inner intrinsic element — the JSX rest-key path
// then forwards them into the emitted spec's `attrs`. Lets a widget set selector
// hooks / accessibility attrs directly on JSX (`<Box data-active="">`) instead of
// mutating `spec.attrs` after building. `undefined` values are dropped (so a
// conditional `data-active={on ? "" : undefined}` omits the attr when off).
//
// `props: object` accepts any typed props interface without requiring a general
// string-index signature. Object.entries on `object` yields [string, unknown][]
// in TS 6+, so no cast is needed to read values.
export function dataAriaAttrs(props: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if ((k.startsWith("data-") || k.startsWith("aria-")) && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

// Returns true and narrows `v` to EventHandler when `v` is a function.  Used in
// place of an `as EventHandler` cast: the props bag is Record<string,unknown>, so
// a `typeof` guard alone widens to `Function`, which is not directly assignable
// to the typed EventHandler signature in strict mode.  The predicate gives TS a
// concrete narrowed type without laundering through `any`.
function isEventHandler(v: unknown): v is EventHandler {
  return typeof v === "function";
}

function collectEvents(props: SpecProps): Record<string, EventHandler> | undefined {
  const on: Record<string, EventHandler> = {};
  for (const [prop, key] of Object.entries(EVENT_PROP_TO_KEY)) {
    const handler = props[prop];
    if (isEventHandler(handler)) on[key] = handler;
  }
  return Object.keys(on).length ? on : undefined;
}

// Build the inert ElementSpec. `attrKeys` lists which props become native
// attributes/properties on the realized element (passed through `attrs`).
export function buildSpec(
  tag: string,
  props: SpecProps,
  attrKeys: readonly string[] = [],
): ElementSpec {
  const attrs: Record<string, unknown> = {};
  for (const k of attrKeys) {
    if (props[k] !== undefined) attrs[k] = props[k];
  }
  const { controllerRef, style, class: cls, children } = props;
  return {
    _pcui: "el",
    tag,
    style,
    class: cls,
    attrs: Object.keys(attrs).length ? attrs : undefined,
    on: collectEvents(props),
    controllerRef: typeof controllerRef === "function" ? controllerRef : undefined,
    children,
  };
}
