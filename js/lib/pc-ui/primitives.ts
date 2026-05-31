// Phase 0 stub primitives — superseded by the full 10-primitive set in Phase 1.
//
// These run HOST-SIDE (pc-ui is host-instantiated and shared into the app
// compartment via the SES module map). CRITICAL SANDBOX INVARIANT: a primitive
// MUST return inert spec DATA — never a DOM node. A returned host node would
// carry `.ownerDocument.defaultView` = the host `window`, handing any app that
// imports a single primitive a full escape out of the SES compartment. The host
// renderer (`realize()` in pc-ui-dom/renderer.ts) is the ONE place specs become
// DOM, and it resolves `style:{}` host-side at render (Phase 0 spike gate C).
//
// Children arrive via props.children (sucrase's automatic JSX runtime), not as
// rest args. This module imports nothing — it is pure, backend-agnostic data.

export type ElementSpec = {
  _pcui: "el";
  tag: string;
  style?: object;
  class?: string;
  on?: Record<string, (...args: unknown[]) => void>;
  children?: unknown;
};

export type BoxProps = {
  style?: object;
  class?: string;
  onClick?: (...args: unknown[]) => void;
  children?: unknown;
};

export function Box(props: BoxProps = {}): ElementSpec {
  return el("div", props);
}

export function Text(props: { style?: object; class?: string; children?: unknown } = {}): ElementSpec {
  return el("span", props);
}

function el(
  tag: string,
  props: { style?: object; class?: string; onClick?: (...args: unknown[]) => void; children?: unknown },
): ElementSpec {
  const on: Record<string, (...args: unknown[]) => void> = {};
  if (typeof props.onClick === "function") on.click = props.onClick;
  return {
    _pcui: "el",
    tag,
    style: props.style,
    class: props.class,
    on: Object.keys(on).length ? on : undefined,
    children: props.children,
  };
}
