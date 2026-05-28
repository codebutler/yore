// useKeyHandler — shell hook. Registers a keyboard handler with the
// current cb-window (set by defineApp's setup()) and tears it down via
// onCleanup when the Solid root disposes (i.e. when the app quits).

import { onCleanup } from "../../../vendor/solid/solid.mjs";
import { isTextInput } from "../../keyboard.js";
import { activeWin } from "./active-win.js";

export function useKeyHandler(fn) {
  const w = activeWin.current;
  if (!w) return;
  const wrapped = (e) => {
    if (isTextInput(e)) return false;
    return fn(e) === true;
  };
  /** @type {any} */ (w).setKeyHandler(wrapped);
  onCleanup(() => {
    if (/** @type {any} */ (w).setKeyHandler) /** @type {any} */ (w).setKeyHandler(null);
  });
}
