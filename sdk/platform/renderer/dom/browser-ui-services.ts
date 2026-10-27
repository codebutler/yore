import type { UiEnvironmentServices } from "../../ui-environment.ts";
import { preferences } from "../../preferences.ts";
import { DomUiScheduler } from "../dom-ui-scheduler.ts";
import type { BrowserKeyboardBinding } from "../browser-keyboard-composition.ts";
import { openLink } from "../../link-opener.ts";
import { observeProIconCanvases } from "./pro-icon-canvases.ts";
import { desktopPointerActionService } from "../../input.ts";

const svgProbeSources = new WeakMap<Uint8Array, string>();
const svgProbe = (event: unknown) =>
  (globalThis as { __svgProbe?: (event: unknown) => void }).__svgProbe?.(event);

/** Browser service ownership shared by explicit DOM and canvas hosts.
 * Font readiness and key context are supplied by the chosen renderer host. */
export function createBrowserUiServices(
  target: HTMLElement,
  bindings: {
    readonly fonts: UiEnvironmentServices["fonts"];
    readonly keyboard: Pick<BrowserKeyboardBinding, "registrations" | "dispose">;
  },
): { services: UiEnvironmentServices; dispose(): void } {
  const document = target.ownerDocument;
  const view = document.defaultView;
  if (!view) throw new Error("UI target has no browser window");
  observeProIconCanvases(document);
  const scheduler = new DomUiScheduler(view);
  const geometryListeners = new Set<() => void>();
  const requests = new Set<AbortController>();
  const wholeDocument = target === document.body || target === document.documentElement;
  let disposed = false;
  const assertLive = () => {
    if (disposed) throw new Error("UI environment is disposed");
  };
  const geometryChanged = () => {
    for (const listener of geometryListeners) listener();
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
  // The pointer's last place, for a menu popped up at the pointer.
  let pointerAt: { x: number; y: number } | null = null;
  const pointerMoved = (event: Event) => {
    const e = event as PointerEvent;
    pointerAt = { x: e.clientX, y: e.clientY };
  };
  const pointerTarget = wholeDocument ? view : target;
  pointerTarget.addEventListener("pointermove", pointerMoved, true);
  pointerTarget.addEventListener("pointerdown", pointerMoved, true);
  const readAsset = async (path: string, signal?: AbortSignal): Promise<Uint8Array> => {
    assertLive();
    const controller = new AbortController();
    requests.add(controller);
    try {
      const response = await view.fetch(new URL(path, document.baseURI), {
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      });
      if (!response.ok) throw new Error(`UI asset ${path}: HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      svgProbeSources.set(bytes, path);
      svgProbe({ kind: "fetch", path, at: performance.now(), bytes: bytes.byteLength });
      assertLive();
      return bytes;
    } finally {
      requests.delete(controller);
    }
  };

  return {
    services: {
      textInput: true,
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
      preferences: preferences(),
      scheduler,
      keyboard: bindings.keyboard.registrations,
      assets: {
        read: readAsset,
        rasterizeSvg: async (bytes, signal, size) => {
          assertLive();
          signal?.throwIfAborted();
          const path = svgProbeSources.get(bytes);
          const started = performance.now();
          svgProbe({ kind: "svgDecodeStart", path, at: started });
          const blob = new Blob([new Uint8Array(bytes)], { type: "image/svg+xml" });
          const url = URL.createObjectURL(blob);
          const image = document.createElement("img");
          try {
            await new Promise<void>((resolve, reject) => {
              const cleanup = () => {
                image.onload = null;
                image.onerror = null;
                signal?.removeEventListener("abort", aborted);
              };
              const aborted = () => {
                cleanup();
                reject(signal?.reason);
              };
              image.onload = () => {
                cleanup();
                resolve();
              };
              image.onerror = () => {
                cleanup();
                reject(new Error("Browser could not decode SVG image"));
              };
              signal?.addEventListener("abort", aborted, { once: true });
              image.src = url;
            });
            svgProbe({ kind: "svgDecodeEnd", path, at: performance.now(), ms: performance.now() - started });
            signal?.throwIfAborted();
            const width = size === "intrinsic" ? image.naturalWidth : 96;
            const height = size === "intrinsic" ? image.naturalHeight : 96;
            if (!width || !height || width > 4096 || height > 4096)
              throw new Error(`SVG image has unsupported dimensions: ${width}x${height}`);
            const canvas = new OffscreenCanvas(width, height);
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) throw new Error("Browser SVG rasterizer is unavailable");
            const rasterAt = performance.now();
            context.drawImage(image, 0, 0, width, height);
            svgProbe({ kind: "svgRaster", path, at: performance.now(), ms: performance.now() - rasterAt, width, height });
            signal?.throwIfAborted();
            return { width, height, data: context.getImageData(0, 0, width, height).data };
          } finally {
            image.src = "";
            URL.revokeObjectURL(url);
          }
        },
      },
      links: { open: (href) => openLink(href) },
      pointer: {
        read: () => pointerAt,
        coarse: () => view.matchMedia("(pointer: coarse)").matches,
      },
      pointerAction: desktopPointerActionService(true),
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
      attempt(() => view.removeEventListener("resize", geometryChanged));
      attempt(() => scale.removeEventListener("change", scaleChanged));
      attempt(() => pointerTarget.removeEventListener("pointermove", pointerMoved, true));
      attempt(() => pointerTarget.removeEventListener("pointerdown", pointerMoved, true));
      geometryListeners.clear();
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Browser UI service disposal failed");
    },
  };
}
