import type { UiEnvironmentServices } from "../../ui-environment.ts";
import { preferences } from "../../preferences.ts";
import { DomUiScheduler } from "../dom-ui-scheduler.ts";
import type { BrowserKeyboardBinding } from "../browser-keyboard-composition.ts";
import { openLink } from "../../link-opener.ts";
import { observeProIconCanvases } from "./pro-icon-canvases.ts";
import { desktopPointerActionService } from "../../input.ts";
import { readLocalStorage } from "../../storage.ts";

/** Unified browser coarse-pointer / touch-affordance check. Respects hardware
 *  `(pointer: coarse)` and `(any-pointer: coarse)` as well as `?mobile=1`,
 *  `localStorage.mobileMode`, and an already-marked `html.mobile` document so
 *  desktop mobile emulation and hybrid tablets never split-brain. */
export function isBrowserCoarsePointer(view: Partial<Window> = window): boolean {
  if (
    (view.matchMedia?.("(pointer: coarse)").matches ?? false) ||
    (view.matchMedia?.("(any-pointer: coarse)").matches ?? false)
  ) {
    return true;
  }
  const search = view.location?.search ?? "";
  const override = search ? new URLSearchParams(search).get("mobile") : null;
  if (override === "1") return true;
  if (override === "0") return false;
  try {
    if (typeof window !== "undefined" && view === window) {
      if (readLocalStorage("mobileMode") === "1") return true;
    } else if (view.localStorage?.getItem("mobileMode") === "1") {
      return true;
    }
  } catch {
    // Storage may be unavailable; media queries remain authoritative.
  }
  return view.document?.documentElement.classList.contains("mobile") ?? false;
}

/** Whether any element along the event's composed path opted into owning touch
 *  gestures (`ownsTouch` / `touch-action: none`). The browser already disables
 *  page pinch-zoom on those elements, so the document `touchmove` zoom guard
 *  leaves multi-touch pointer/touch handlers free to process pinch gestures. */
export function targetOwnsTouch(event: Event): boolean {
  const path =
    typeof event.composedPath === "function"
      ? event.composedPath()
      : event.target
        ? [event.target]
        : [];
  for (const node of path) {
    if ((node as { readonly nodeType?: unknown }).nodeType !== 1) {
      continue;
    }
    const element = node as {
      readonly style?: { readonly touchAction?: string };
      readonly ownerDocument?: { readonly defaultView?: Window | null } | null;
    };
    if (element.style?.touchAction === "none") return true;
    const computed = element.ownerDocument?.defaultView?.getComputedStyle(node as Element);
    if (computed?.touchAction === "none") return true;
  }
  return false;
}

function readDocumentViewport(view: Window): { readonly width: number; readonly height: number } {
  const innerWidth = view.innerWidth;
  const innerHeight = view.innerHeight;
  const vv = view.visualViewport;
  if (vv && vv.width > 0 && vv.height > 0 && Math.abs((vv.scale || 1) - 1) < 0.05) {
    const width = Math.round(vv.width);
    const height = Math.round(vv.height);
    return {
      width: innerWidth > 0 ? Math.min(innerWidth, width) : width,
      height: innerHeight > 0 ? Math.min(innerHeight, height) : height,
    };
  }
  return { width: innerWidth, height: innerHeight };
}

function deepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function isEditableElement(element: Element | null): element is HTMLElement {
  if (!element || typeof (element as HTMLElement).scrollIntoView !== "function") return false;
  const tag = element.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (element as HTMLElement).isContentEditable;
}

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
  const visualViewport = wholeDocument ? view.visualViewport : null;
  let lastWholeHeight = wholeDocument ? readDocumentViewport(view).height : 0;
  let cancelReveal: (() => void) | null = null;
  let disposed = false;
  const assertLive = () => {
    if (disposed) throw new Error("UI environment is disposed");
  };
  const scheduleFocusedEditableReveal = () => {
    cancelReveal?.();
    cancelReveal = scheduler.frame(() => {
      cancelReveal = null;
      if (disposed) return;
      const active = deepActiveElement(document);
      if (!isEditableElement(active)) return;
      const rect = active.getBoundingClientRect();
      if (!(rect.height > 0)) return;
      const visibleTop = visualViewport?.offsetTop ?? 0;
      const visibleBottom = visibleTop + readDocumentViewport(view).height;
      if (rect.bottom > visibleBottom || rect.top < visibleTop) {
        active.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
  };
  const geometryChanged = () => {
    let shrank = false;
    if (wholeDocument) {
      const nextHeight = readDocumentViewport(view).height;
      shrank = nextHeight > 0 && nextHeight < lastWholeHeight;
      lastWholeHeight = nextHeight;
    }
    for (const listener of geometryListeners) listener();
    if (shrank) scheduleFocusedEditableReveal();
  };
  const resize = new ResizeObserver(geometryChanged);
  resize.observe(target);
  view.addEventListener("resize", geometryChanged);
  visualViewport?.addEventListener("resize", geometryChanged);
  visualViewport?.addEventListener("scroll", geometryChanged);
  // Moving between displays can change scale without changing CSS dimensions.
  let scale = view.matchMedia(`(resolution: ${String(view.devicePixelRatio)}dppx)`);
  const scaleChanged = () => {
    scale.removeEventListener("change", scaleChanged);
    scale = view.matchMedia(`(resolution: ${String(view.devicePixelRatio)}dppx)`);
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
      if (!response.ok) throw new Error(`UI asset ${path}: HTTP ${String(response.status)}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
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
          const size = wholeDocument
            ? readDocumentViewport(view)
            : { width: target.clientWidth, height: target.clientHeight };
          return {
            width: size.width,
            height: size.height,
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
                // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
                // oxlint-disable-next-line typescript/prefer-promise-reject-errors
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
            signal?.throwIfAborted();
            const width = size === "intrinsic" ? image.naturalWidth : 96;
            const height = size === "intrinsic" ? image.naturalHeight : 96;
            if (!width || !height || width > 4096 || height > 4096)
              throw new Error(
                `SVG image has unsupported dimensions: ${String(width)}x${String(height)}`,
              );
            const canvas = new OffscreenCanvas(width, height);
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) throw new Error("Browser SVG rasterizer is unavailable");
            context.drawImage(image, 0, 0, width, height);
            signal?.throwIfAborted();
            return { width, height, data: context.getImageData(0, 0, width, height).data };
          } finally {
            image.src = "";
            URL.revokeObjectURL(url);
          }
        },
      },
      links: {
        open: (href) => {
          openLink(href);
        },
      },
      pointer: {
        read: () => pointerAt,
        coarse: () => isBrowserCoarsePointer(view),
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
      attempt(() => {
        cancelReveal?.();
        cancelReveal = null;
      });
      attempt(bindings.keyboard.dispose);
      attempt(() => {
        scheduler.dispose();
      });
      for (const controller of requests)
        attempt(() => {
          controller.abort();
        });
      requests.clear();
      attempt(() => {
        resize.disconnect();
      });
      attempt(() => {
        view.removeEventListener("resize", geometryChanged);
      });
      attempt(() => {
        visualViewport?.removeEventListener("resize", geometryChanged);
      });
      attempt(() => {
        visualViewport?.removeEventListener("scroll", geometryChanged);
      });
      attempt(() => {
        scale.removeEventListener("change", scaleChanged);
      });
      attempt(() => {
        pointerTarget.removeEventListener("pointermove", pointerMoved, true);
      });
      attempt(() => {
        pointerTarget.removeEventListener("pointerdown", pointerMoved, true);
      });
      geometryListeners.clear();
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Browser UI service disposal failed");
    },
  };
}
