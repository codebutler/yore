// Media widgets — <video>, <audio>, <progress>, <input type=color>,
// <img>. Thin pc-ui wrappers so apps don't reach for `h()` for these
// tags. (Foreign HTML content goes through Webview, not a raw iframe.)

import { h } from "../renderer.js";

/** `<video>`. Pass `src`, `srcObject` (via ref), `autoplay`, `muted`,
 *  `playsinline`, `controls`, `loop`, etc. */
export function Video(props) {
  return h("video", props || {});
}

/** `<audio>`. */
export function Audio(props) {
  return h("audio", props || {});
}

/** `<progress>`. Pass `value` (number or () => number) and `max`. */
export function Progress(props) {
  return h("progress", props || {});
}

/** `<input type="color">` — small color picker for inline use. */
export function Color(props) {
  return h("input", { ...(props || {}), type: "color" });
}

/** Raw `<img>` element. Distinct from the universal `Image` primitive
 *  (which is the icon-via-mask trick that resolves to a `<span>` with
 *  CSS mask-image). Use Img when you need a real `<img>` — for avatars,
 *  identicons, multi-color SVGs, photos. */
export function Img(props) {
  return h("img", props || {});
}
