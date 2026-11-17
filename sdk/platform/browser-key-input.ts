// Browser keyboard events become renderer-neutral key samples here.
import type { KeyInputContext } from "./keyboard.ts";
import type { KeySample } from "./input.ts";
import { localKeysAttributeAllows } from "./local-keys.ts";

export function eventInText(event: Event): boolean {
  return targetInText(event.composedPath()[0] ?? event.target);
}

function targetInText(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") {
    return true;
  }
  return target instanceof HTMLElement && target.isContentEditable;
}

/** A textarea or a contentEditable host (CodeMirror, the rich-text editor):
 *  somewhere Enter inserts a line. */
export function eventInMultilineText(event: Event): boolean {
  return targetInMultilineText(event.composedPath()[0] ?? event.target);
}

function targetInMultilineText(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.tagName === "TEXTAREA") return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

/** Resolve browser target context from the one path captured for initial routing. */
export function keyContextFromPath(
  event: KeyboardEvent,
  path: readonly EventTarget[],
): KeyInputContext {
  return Object.freeze({
    inText: targetInText(path[0] ?? event.target),
    inMultilineText: targetInMultilineText(path[0] ?? event.target),
    inLocalControl: path.some((node) => {
      if (!(node instanceof Element)) return false;
      const keys = node.getAttribute("data-yore-local-keys");
      return keys !== null && localKeysAttributeAllows(keys, event.key);
    }),
  });
}

/** Convert one native transition using context already selected by its owner. */
export function keySampleWithContextFrom(
  event: KeyboardEvent,
  kind: "down" | "up",
  context: KeyInputContext,
): KeySample {
  return {
    kind,
    key: event.key,
    code: event.code,
    // Preserve the native legacy key code carried by the keyboard/IME protocol.
    // oxlint-disable-next-line typescript/no-deprecated
    keyCode: event.keyCode,
    location: event.location,
    repeat: event.repeat,
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    ...context,
    composing: event.isComposing,
    preventDefault: () => {
      event.preventDefault();
    },
    stopPropagation: () => {
      event.stopPropagation();
    },
    consume: () => {
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

export function keySampleFrom(event: KeyboardEvent, kind: "down" | "up"): KeySample {
  const path = event.composedPath();
  return keySampleWithContextFrom(event, kind, keyContextFromPath(event, path));
}
