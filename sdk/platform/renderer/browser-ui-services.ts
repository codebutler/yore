import type { UiEnvironmentServices } from "../ui-environment.ts";
import { ACCENT_IDS, themePalette, type AccentId } from "../theme-palette.ts";
import { DomUiScheduler } from "./dom-ui-scheduler.ts";
import type { BrowserKeyboardBinding } from "./browser-keyboard-composition.ts";
import { openLink } from "../link-opener.ts";

/** Browser service ownership shared by explicit DOM and canvas hosts.
 * Font readiness and key context are supplied by the chosen renderer host. */
export function createBrowserUiServices(
  target: HTMLElement,
  bindings: {
    readonly fonts: UiEnvironmentServices["fonts"];
    readonly keyboard: BrowserKeyboardBinding;
  },
): { services: UiEnvironmentServices; dispose(): void } {
  const document = target.ownerDocument;
  const view = document.defaultView;
  if (!view) throw new Error("UI target has no browser window");
  const scheduler = new DomUiScheduler(view);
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
      keyboard: bindings.keyboard.registrations,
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
      const failures: unknown[] = [];
      const attempt = (operation: () => void) => {
        try {
          operation();
        } catch (error) {
          failures.push(error);
        }
      };
      attempt(bindings.keyboard.dispose);
      attempt(() => scheduler.dispose());
      for (const controller of requests) attempt(() => controller.abort());
      requests.clear();
      attempt(() => resize.disconnect());
      attempt(() => attributes.disconnect());
      attempt(() => view.removeEventListener("resize", geometryChanged));
      attempt(() => scale.removeEventListener("change", scaleChanged));
      attempt(() => dark.removeEventListener("change", preferencesChanged));
      attempt(() => motion.removeEventListener("change", preferencesChanged));
      geometryListeners.clear();
      preferenceListeners.clear();
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Browser UI service disposal failed");
    },
  };
}
