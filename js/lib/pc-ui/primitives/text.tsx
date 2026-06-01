// Text — <span>, inline or block (style-driven). Returns an inert ElementSpec
// (see ./spec.ts for the sandbox invariant).
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";
import { dataAriaAttrs } from "./spec.ts";

export interface TextProps {
  style?: StyleObject;
  class?: string;
  title?: string;
  children?: WidgetTree;
  /** `data-*` selector hooks set directly on JSX, forwarded to the element's attrs. */
  [key: `data-${string}`]: string | undefined;
  /** `aria-*` accessibility attributes set directly on JSX, forwarded to the element's attrs. */
  [key: `aria-${string}`]: string | undefined;
}

export function Text(props: TextProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("span"), same attr allowlist (only `title`
  // becomes an attr; style/class/children pass through their own channels), so
  // the emitted spec is identical to the prior `buildSpec("span", props,
  // ["title"])`. data-*/aria-* keys are spread onto the intrinsic so the JSX
  // rest-key path forwards them into attrs (e.g. `<Text data-label="">`).
  return (
    <span
      {...dataAriaAttrs(props)}
      title={props.title}
      style={props.style}
      class={props.class}
    >
      {props.children}
    </span>
  ) as ElementSpec;
}
