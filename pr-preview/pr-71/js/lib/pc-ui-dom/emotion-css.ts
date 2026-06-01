import { createInstance } from "/vendor/emotion/emotion.mjs";

// One emotion cache+sheet per app window, bound to the window's shadow
// root so hashed classes insert INTO the shadow (not document.head,
// where they couldn't cross the boundary). Host-realm code: emotion runs
// here, never inside the app compartment (Phase 0 spike gate C).
export function makeEmotionInstance(shadowRoot: ShadowRoot): (style: object) => string {
  const instance = createInstance({
    key: "pcui",
    container: shadowRoot as unknown as HTMLElement,
  });
  return instance.css as (style: object) => string;
}
