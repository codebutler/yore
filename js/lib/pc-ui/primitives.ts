// The 10-primitive port surface (+ Box/Text). These run HOST-SIDE (pc-ui is
// host-instantiated and shared into the app compartment via the SES module
// map), but each primitive returns INERT spec DATA — never a DOM node.
//
// CRITICAL SANDBOX INVARIANT: a returned host DOM node would carry
// `.ownerDocument.defaultView` = the host `window`, handing any app that
// imports a single primitive a full escape out of the SES compartment. So a
// primitive is a pure data builder: it returns an `ElementSpec`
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
  StandardEventProps,
  BoxController,
  EventHandler,
  WidgetTree,
  NativeSelectOption,
} from "./types.ts";

export type { ElementSpec } from "./types.ts";
export type { NativeSelectOption } from "./types.ts";

// ── Event-prop → projected `on` map ──────────────────────────────────────────
// Maps the camelCase prop name apps write (onPointerDown) to the lowercase
// event key the renderer wires a native listener for (pointerdown). Drag props
// map to the dragstart/dragover/drop keys; the host impl projects the native
// DataTransfer into a DragPayload before calling them.
const EVENT_PROP_TO_KEY: Record<string, string> = {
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
function buildSpec(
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

// ── Box ──────────────────────────────────────────────────────────────────
// The workhorse: flex container, drop zone, drag source. Full standard event
// surface + controllerRef. `scrollbar` resolves to scrollbar styling at the
// host (see primitives-impl). `tabIndex`/`draggable`/`title` pass through as
// attrs so a Box can be focusable / a native drag source.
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

// ── Text ─────────────────────────────────────────────────────────────────
// <span>, inline or block (style-driven).
export interface TextProps {
  style?: StyleObject;
  class?: string;
  title?: string;
  children?: WidgetTree;
}

export function Text(props: TextProps = {}): ElementSpec {
  return buildSpec("span", props as Record<string, unknown>, ["title"]);
}

// ── Image ───────────────────────────────────────────────────────────────
// <img>, mask-able (icon glyphs). Also the surface a Canvas Skia result blits
// into (canvas backend concern — the DOM backend renders a plain <img>).
export interface ImageProps {
  style?: StyleObject;
  class?: string;
  src?: string;
  alt?: string;
  width?: number;
  height?: number;
  onClick?: (e: MouseEvent) => void;
  children?: WidgetTree;
}

export function Image(props: ImageProps = {}): ElementSpec {
  return buildSpec("img", props as Record<string, unknown>, ["src", "alt", "width", "height"]);
}

// ── Canvas ──────────────────────────────────────────────────────────────
// <canvas> drawing surface. Phase 1 wires the element + a 2D-context fallback
// draw path; the Skia binding (`draw(skCanvas)`) arrives with the canvas
// backend. `draw` is carried so Viewer (Phase 7) can use it now; the DOM impl
// hands it a CanvasRenderingContext2D.
export interface CanvasProps extends Pick<StandardEventProps,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onWheel" | "controllerRef"> {
  style?: StyleObject;
  class?: string;
  width?: number;
  height?: number;
  // Host-realm draw callback. The DOM backend passes a 2D context; the canvas
  // backend will pass an SkCanvas. Apps treat it as opaque draw target.
  draw?: (ctx: unknown) => void;
  children?: WidgetTree;
}

export function Canvas(props: CanvasProps = {}): ElementSpec {
  const spec = buildSpec("canvas", props as Record<string, unknown>, ["width", "height"]);
  // `draw` is a host-realm callback, not a DOM attribute — it goes on the typed
  // `host` channel (NOT `attrs`), so the inert DOM-attr bag never carries an
  // executable callback (the impl reads spec.host.draw directly).
  if (typeof props.draw === "function") {
    spec.host = { ...(spec.host ?? {}), draw: props.draw };
  }
  return spec;
}

// ── Form primitives ─────────────────────────────────────────────────────
// Native elements — the browser owns IME, mobile keyboards, a11y, validation.
// `value`/`checked`/`onChange` etc. pass straight through.

export interface InputProps extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  type?: "text" | "password" | "email" | "url" | "tel" | "search" | "number";
  value?: string;
  onChange?: (value: string) => void;
  onInput?: (value: string) => void;
  placeholder?: string;
  autofocus?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  inputMode?: string;
  autocomplete?: string;
  name?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
}

const INPUT_ATTRS = [
  "type", "value", "placeholder", "autofocus", "readOnly", "disabled",
  "inputMode", "autocomplete", "name", "min", "max", "step",
] as const;

export function Input(props: InputProps = {}): ElementSpec {
  const p = { ...props } as Record<string, unknown>;
  if (p.type === undefined) p.type = "text";
  return buildSpec("input", p, INPUT_ATTRS);
}

export interface TextAreaProps extends Pick<StandardEventProps, "onKeyDown" | "onKeyUp" | "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  value?: string;
  onChange?: (value: string) => void;
  onInput?: (value: string) => void;
  placeholder?: string;
  autofocus?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  name?: string;
  rows?: number;
  wrap?: "soft" | "hard" | "off";
}

const TEXTAREA_ATTRS = [
  "value", "placeholder", "autofocus", "readOnly", "disabled", "name", "rows", "wrap",
] as const;

export function TextArea(props: TextAreaProps = {}): ElementSpec {
  return buildSpec("textarea", props as Record<string, unknown>, TEXTAREA_ATTRS);
}

export interface CheckboxProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
}

export function Checkbox(props: CheckboxProps = {}): ElementSpec {
  const p = { ...props, type: "checkbox" } as Record<string, unknown>;
  return buildSpec("input", p, ["type", "checked", "disabled", "name"]);
}

export interface RadioProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  value?: string;
}

export function Radio(props: RadioProps = {}): ElementSpec {
  const p = { ...props, type: "radio" } as Record<string, unknown>;
  return buildSpec("input", p, ["type", "checked", "disabled", "name", "value"]);
}

export interface RangeProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  onChange?: (value: number) => void;
  onInput?: (value: number) => void;
  disabled?: boolean;
  name?: string;
}

export function Range(props: RangeProps = {}): ElementSpec {
  const p = { ...props, type: "range" } as Record<string, unknown>;
  // ORDER MATTERS: min/max/step must apply BEFORE value. A native range input
  // clamps `value` to its CURRENT [min,max] (default 0–100) at the instant it's
  // set, so applying value first clamps it against the wrong range (e.g.
  // value=250 with min=200/max=300 clamps to 100, then widening the range can't
  // un-clamp it). attrs preserves insertion order, and the impl iterates attrs
  // in order, so listing the bounds first is what keeps the value intact.
  return buildSpec("input", p, ["type", "min", "max", "step", "value", "disabled", "name"]);
}

export interface NativeSelectProps extends Pick<StandardEventProps, "onFocus" | "onBlur"> {
  style?: StyleObject;
  class?: string;
  value?: string;
  onChange?: (value: string) => void;
  options: NativeSelectOption[];
  disabled?: boolean;
  name?: string;
}

export function NativeSelect(props: NativeSelectProps): ElementSpec {
  const spec = buildSpec("select", props as unknown as Record<string, unknown>, [
    "value", "disabled", "name",
  ]);
  // options is structured data, not a DOM attribute — it goes on the typed
  // `host` channel (the impl builds <option> children from it).
  spec.host = { ...(spec.host ?? {}), options: props.options ?? [] };
  return spec;
}

export interface FileInputProps {
  style?: StyleObject;
  class?: string;
  accept?: string;
  multiple?: boolean;
  // Receives the picked File objects. (Distinct from pc-os/files.pickPath,
  // which is VFS-aware.)
  onPick?: (files: File[]) => void;
  controllerRef?: (c: BoxController) => void;
}

export function FileInput(props: FileInputProps = {}): ElementSpec {
  const p = { ...props, type: "file" } as Record<string, unknown>;
  const spec = buildSpec("input", p, ["type", "accept", "multiple"]);
  // onPick is a host-realm callback (the impl wires it to `change`, projecting
  // the file list); it goes on the typed `host` channel, NOT `attrs`. The impl
  // hides the element + exposes a trigger via controllerRef.
  if (typeof props.onPick === "function") {
    spec.host = { ...(spec.host ?? {}), onPick: props.onPick };
  }
  return spec;
}
