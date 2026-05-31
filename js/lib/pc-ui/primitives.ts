// Phase 0 stub primitives — superseded by the full 10-primitive set in Phase 1.
//
// These run HOST-SIDE (pc-ui is host-instantiated and shared into the app
// compartment via the SES module map), so calling activeCss(style) here is
// host-side style resolution (Phase 0 spike gate C): the app authors an inert
// `style:{}` object; the host's per-window emotion instance turns it into a
// hashed class during render. Children arrive via props.children (sucrase's
// automatic JSX runtime), not as rest args.
import { activeCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { createEl } from "/js/lib/pc-ui-dom/renderer.ts";

export type BoxProps = { style?: object; class?: string; onClick?: () => void; children?: unknown };

export function Box(props: BoxProps = {}): Node {
  return createEl("div", classFor(props), props.children);
}

export function Text(props: { style?: object; class?: string; children?: unknown } = {}): Node {
  return createEl("span", classFor(props), props.children);
}

function classFor(props: { style?: object; class?: string }): string | undefined {
  const styleClass = props.style ? activeCss(props.style) : undefined;
  if (styleClass && props.class) return `${styleClass} ${props.class}`;
  return styleClass ?? props.class;
}
