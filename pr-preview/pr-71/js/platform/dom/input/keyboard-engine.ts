// Keyboard SOURCE (DOM target) — the host half of the keyboard broker: ONE
// capture-phase document keydown listener that projects each raw host
// KeyboardEvent into a frozen inert KeyEvent, hands it to the agnostic broker's
// dispatch callback, and (if the callback consumes) preventDefaults +
// stopImmediatePropagations host-side. The handler-stack / per-window-routing /
// dispatch-ordering POLICY lives in js/runtime/input/keyboard-broker.ts. HOST
// realm (DOM allowed).
//
// SES SAFETY — inert-data contract: the raw KeyboardEvent NEVER leaves this
// module. The dispatch callback only ever receives the frozen scalar-only
// KeyEvent (no target/view/ownerDocument), closing the
// e.target.ownerDocument.defaultView escape hatch. preventDefault is host-side.
import type { KeyEvent } from "/js/platform/contract/input.ts";

// Project a live KeyboardEvent into an inert frozen KeyEvent. Called host-side in
// the listener — the raw event never leaves this module.
function projectEvent(e: KeyboardEvent): KeyEvent {
  return Object.freeze({
    key: e.key,
    code: e.code,
    keyCode: e.keyCode,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    metaKey: e.metaKey,
    repeat: e.repeat,
    isComposing: e.isComposing,
  });
}

interface KeyboardHost {
  document?: {
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void;
    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void;
  };
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const host = globalThis as KeyboardHost;

/**
 * Subscribe to the global capture-phase keydown stream. Each event is projected
 * to an inert KeyEvent and passed to `cb`; returning `true` consumes it
 * (preventDefault + stopImmediatePropagation, host-side). Returns an unsubscribe
 * fn. The broker (js/runtime) calls this exactly once.
 */
export function onKeyDown(cb: (e: KeyEvent) => boolean): () => void {
  const listener = (evt: Event): void => {
    if (!(evt instanceof KeyboardEvent)) return;
    let consumed = false;
    try {
      consumed = cb(projectEvent(evt)) === true;
    } catch (err) {
      console.error("[keyboard-source] dispatch threw:", err);
    }
    if (consumed) {
      evt.preventDefault();
      evt.stopImmediatePropagation();
    }
  };
  host.document?.addEventListener("keydown", listener, true);
  return (): void => host.document?.removeEventListener("keydown", listener, true);
}

/** True when the focused element is a text input where the user is typing.
 *  Reads document.activeElement host-side. */
export function isTextInput(_e?: KeyEvent): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const doc = (globalThis as Record<string, unknown>)["document"] as Record<string, unknown> | undefined;
  if (!doc) return false;
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const HE = (globalThis as Record<string, unknown>)["HTMLElement"] as (new (...args: unknown[]) => object) | undefined;
  const t = doc["activeElement"];
  if (!HE || !(t instanceof HE)) return false;
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const el = t as Record<string, unknown>;
  const tag = el["tagName"];
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el["isContentEditable"]) return true;
  return false;
}
