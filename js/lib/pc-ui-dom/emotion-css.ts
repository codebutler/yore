import { createInstance } from "/vendor/emotion/emotion.mjs";

// One emotion cache+sheet per app window, bound to the window's shadow
// root so hashed classes insert INTO the shadow (not document.head,
// where they couldn't cross the boundary). Host-realm code: emotion runs
// here, never inside the app compartment (Phase 0 spike gate C).

// Emotion style-object type: the shape passed to emotion's css() function.
// Intentionally broad (no index signature) so (style: CSSObject) functions
// remain assignable to (style: object) — satisfying contravariance at call
// sites like mountWidget / withActiveCss that accept the latter. The runtime
// contract (emotion iterates string keys for CSS properties) is enforced by
// emotion itself, not by a TypeScript index signature. Exported so sibling
// modules (global-emotion.ts) can share this type instead of re-declaring it.
export type CSSObject = object;

export function makeEmotionInstance(shadowRoot: ShadowRoot): (style: object) => string {
  // createInstance is any-typed (the vendor bundle carries // @ts-nocheck so
  // allowJs yields any). ShadowRoot extends Node, which is what @emotion/cache
  // Options.container actually accepts — no cast needed on shadowRoot.
  // Wrapping instance.css in a typed closure avoids casting the any method
  // reference directly: the closure's declared signature is the type contract,
  // and calling an any-typed function returns any, which TypeScript accepts as
  // the declared string return type without a cast.
  const instance = createInstance({ key: "pcui", container: shadowRoot });
  return (style: object): string => instance.css(style);
}
