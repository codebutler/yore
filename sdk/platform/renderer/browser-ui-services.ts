import type { UiEnvironmentServices } from "../ui-environment.ts";
import type { KeyInput } from "../keyboard.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
import { ACCENT_IDS, themePalette, type AccentId } from "../theme-palette.ts";
import { DomUiScheduler } from "./dom-ui-scheduler.ts";
import { openLink } from "../link-opener.ts";

type LocalKeyOwner = (event: KeyboardEvent, kind: "down" | "up") => boolean;
const localKeyOwners = new WeakMap<EventTarget, LocalKeyOwner>();
const localKeyDeliveries = new WeakMap<Event, boolean>();

/** Browser service ownership shared by explicit DOM and canvas hosts.
 * Font readiness and key context are supplied by the chosen renderer host. */
export function createBrowserUiServices(
  target: HTMLElement,
  bindings: {
    readonly fonts: UiEnvironmentServices["fonts"];
    readonly keyInput: (event: KeyboardEvent, kind: "down" | "up") => KeyInput;
  },
): { services: UiEnvironmentServices; dispose(): void } {
  const document = target.ownerDocument;
  const view = document.defaultView;
  if (!view) throw new Error("UI target has no browser window");
  const scheduler = new DomUiScheduler(view);
  const keyboard = new UiKeyboard();
  const geometryListeners = new Set<() => void>();
  const preferenceListeners = new Set<() => void>();
  const requests = new Set<AbortController>();
  const dark = view.matchMedia("(prefers-color-scheme: dark)");
  const motion = view.matchMedia("(prefers-reduced-motion: reduce)");
  const wholeDocument = target === document.body || target === document.documentElement;
  let disposed = false;
  const assertLive = () => {
    if (disposed) throw new Error("UI environment is disposed");
  };
  const geometryChanged = () => {
    for (const listener of geometryListeners) listener();
  };
  const preferencesChanged = () => {
    for (const listener of preferenceListeners) listener();
  };
  const resize = new ResizeObserver(geometryChanged);
  resize.observe(target);
  view.addEventListener("resize", geometryChanged);
  // Moving between displays can change scale without changing CSS dimensions.
  let scale = view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`);
  const scaleChanged = () => {
    scale.removeEventListener("change", scaleChanged);
    scale = view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`);
    scale.addEventListener("change", scaleChanged);
    geometryChanged();
  };
  scale.addEventListener("change", scaleChanged);
  const attributes = new MutationObserver(preferencesChanged);
  attributes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-accent"],
  });
  dark.addEventListener("change", preferencesChanged);
  motion.addEventListener("change", preferencesChanged);
  const localKeys: LocalKeyOwner = (event, kind) => {
    const previous = localKeyDeliveries.get(event);
    if (previous !== undefined) return previous;
    localKeyDeliveries.set(event, false);
    const consumed = keyboard.dispatch(bindings.keyInput(event, kind));
    // stopPropagation is a closed local disposition: do not fall through to
    // the outer desktop broker, while preserving the original native default.
    const stopped = event.cancelBubble;
    localKeyDeliveries.set(event, consumed || stopped);
    return consumed || stopped;
  };
  const routeKeys = (event: KeyboardEvent, kind: "down" | "up") => {
    if (!wholeDocument) return localKeys(event, kind);
    // Global capture runs before target capture. Offer the focused host its
    // controls first, without dispatching twice when the event reaches it.
    for (const node of event.composedPath()) {
      const owner = localKeyOwners.get(node);
      if (!owner) continue;
      if (owner(event, kind)) return true;
      break;
    }
    return keyboard.dispatch(bindings.keyInput(event, kind));
  };
  if (!wholeDocument) localKeyOwners.set(target, localKeys);
  const keyDown = (event: Event) => routeKeys(event as KeyboardEvent, "down");
  const keyUp = (event: Event) => routeKeys(event as KeyboardEvent, "up");
  const keyTarget = wholeDocument ? view : target;
  keyTarget.addEventListener("keydown", keyDown, true);
  keyTarget.addEventListener("keyup", keyUp, true);
  // The pointer's last place, for a menu popped up at the pointer.
  let pointerAt: { x: number; y: number } | null = null;
  const pointerMoved = (event: Event) => {
    const e = event as PointerEvent;
    pointerAt = { x: e.clientX, y: e.clientY };
  };
  keyTarget.addEventListener("pointermove", pointerMoved, true);
  keyTarget.addEventListener("pointerdown", pointerMoved, true);

  return {
    services: {
      geometry: {
        read: () => {
          assertLive();
          return {
            width: wholeDocument ? view.innerWidth : target.clientWidth,
            height: wholeDocument ? view.innerHeight : target.clientHeight,
            scale: view.devicePixelRatio,
          };
        },
        subscribe: (listener) => {
          assertLive();
          geometryListeners.add(listener);
          return () => {
            geometryListeners.delete(listener);
          };
        },
      },
      preferences: {
        read: () => {
          assertLive();
          const selected = document.documentElement.getAttribute("data-accent");
          const accent = ACCENT_IDS.find((id: AccentId) => id === selected) ?? "blue";
          return {
            palette: themePalette(dark.matches ? "dark" : "light", accent),
            colorScheme: dark.matches ? "dark" : "light",
            reducedMotion: motion.matches,
          };
        },
        subscribe: (listener) => {
          assertLive();
          preferenceListeners.add(listener);
          return () => {
            preferenceListeners.delete(listener);
          };
        },
      },
      scheduler,
      keyboard,
      assets: {
        read: async (path, signal) => {
          assertLive();
          const controller = new AbortController();
          requests.add(controller);
          try {
            const response = await view.fetch(new URL(path, document.baseURI), {
              signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
            });
            if (!response.ok) throw new Error(`UI asset ${path}: HTTP ${response.status}`);
            const bytes = new Uint8Array(await response.arrayBuffer());
            assertLive();
            return bytes;
          } finally {
            requests.delete(controller);
          }
        },
      },
      links: { open: (href) => openLink(href) },
      pointer: { read: () => pointerAt },
      fonts: {
        ready: async (families) => {
          assertLive();
          await bindings.fonts.ready(families);
          assertLive();
        },
      },
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
      keyboard.dispose();
      for (const controller of requests) controller.abort();
      requests.clear();
      resize.disconnect();
      attributes.disconnect();
      view.removeEventListener("resize", geometryChanged);
      scale.removeEventListener("change", scaleChanged);
      dark.removeEventListener("change", preferencesChanged);
      motion.removeEventListener("change", preferencesChanged);
      keyTarget.removeEventListener("keydown", keyDown, true);
      keyTarget.removeEventListener("keyup", keyUp, true);
      keyTarget.removeEventListener("pointermove", pointerMoved, true);
      keyTarget.removeEventListener("pointerdown", pointerMoved, true);
      if (localKeyOwners.get(target) === localKeys) localKeyOwners.delete(target);
      geometryListeners.clear();
      preferenceListeners.clear();
    },
  };
}
