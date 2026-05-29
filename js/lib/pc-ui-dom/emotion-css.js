// Per-window emotion instance. Each app window owns its own
// CSS-in-JS cache + sheet, attached to its cb-body shadow root via
// `container: shadowRoot`. Without per-window caches, emotion's
// default `css()` injects into document.head where the rules can't
// cross the shadow boundary into the app body.

import { createInstance } from "emotion-css";

export function makeEmotionInstance(shadowRoot) {
  // createInstance takes the SAME options as createCache and builds
  // its own cache + sheet bound to those options. We give it the
  // shadow root as the container so rules go INTO the shadow.
  const instance = createInstance({ key: "pcui", container: shadowRoot });
  return instance.css;
}
