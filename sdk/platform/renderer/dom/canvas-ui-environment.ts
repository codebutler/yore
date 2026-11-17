import { createCanvasPresentation } from "./canvas-presentation.ts";
import type { CanvasKit, Surface } from "../../../../vendor/canvaskit/canvaskit.cjs";
import { UiEnvironment } from "../../ui-environment.ts";
import { WINDOW_TYPOGRAPHY } from "../../font-assets.ts";
import type { NativeFontAssets } from "../../font-assets.ts";
import type { TypographyState } from "../types.ts";
import { createBrowserUiServices } from "./browser-ui-services.ts";
import type { BrowserKeyboardComposition } from "../browser-keyboard-composition.ts";
import { cssCursor } from "./css-cursor.ts";
import { SkiaText } from "../skia-text.ts";
import { interactionKeyIsLocal } from "../../local-keys.ts";
import { printCanvasSnapshot } from "./print.ts";
import { canvasPrintCrop } from "../canvas-print-crop.ts";
import { SkiaWidgetRenderer, type SkiaTarget, type SkiaTree } from "../skia-renderer.ts";
import { promiseFrom } from "../../../std/promise.ts";

export function requestCanvasPointerStreamCapture(
  canvas: Pick<HTMLCanvasElement, "setPointerCapture" | "hasPointerCapture">,
  pointerId: number,
): "confirmed" | "refused" {
  try {
    canvas.setPointerCapture(pointerId);
    return canvas.hasPointerCapture(pointerId) ? "confirmed" : "refused";
  } catch {
    return "refused";
  }
}

/** Single-root browser presentation host. Desktop stacking is a separate host policy. */
export function createCanvasUiEnvironment(
  canvas: HTMLCanvasElement,
  options: {
    readonly kit: CanvasKit;
    readonly fonts: NativeFontAssets<NonNullable<TypographyState["family"]>>;
    readonly keyboard: BrowserKeyboardComposition;
    readonly presentation?: "auto" | "software";
  },
): UiEnvironment {
  const { kit } = options;
  const text = new SkiaText(kit, options.fonts);
  let tree: SkiaTree | null = null;
  let surface: Surface | null = null;
  let presentation: ReturnType<typeof createCanvasPresentation> | null = null;
  let disposed = false;
  let contextLost = false;
  let cancelFrame: (() => void) | null = null;
  const captures = new Set<number>();
  const previousCursor = canvas.style.getPropertyValue("cursor");
  const previousCursorPriority = canvas.style.getPropertyPriority("cursor");
  let realizedCursor: string | null = null;
  const previousTouchAction = canvas.style.touchAction;
  canvas.style.touchAction = "none";
  const previousTabIndex = canvas.getAttribute("tabindex");
  canvas.tabIndex = 0;
  const previousOutlineStyle = canvas.style.getPropertyValue("outline-style");
  const previousOutlinePriority = canvas.style.getPropertyPriority("outline-style");
  let widgetOutline = false;
  const restoreCursor = () => {
    if (previousCursor) canvas.style.setProperty("cursor", previousCursor, previousCursorPriority);
    else canvas.style.removeProperty("cursor");
  };
  const syncPointerCursor = () => {
    const value =
      !disposed && tree && !tree.stopped && tree.scene.has(tree.scene.rootId)
        ? renderer.pointerCursor(tree)
        : null;
    const serialized = value == null ? null : (cssCursor(value) ?? null);
    if (serialized === realizedCursor) return;
    realizedCursor = serialized;
    if (serialized === null) {
      restoreCursor();
      return;
    }
    canvas.style.setProperty("cursor", serialized);
  };
  const syncFocusOutline = () => {
    const suppress =
      !disposed &&
      document.activeElement === canvas &&
      tree !== null &&
      !tree.stopped &&
      tree.visible &&
      tree.active &&
      tree.focus !== null;
    if (suppress === widgetOutline) return;
    widgetOutline = suppress;
    if (suppress) canvas.style.setProperty("outline-style", "none", "important");
    else if (previousOutlineStyle)
      canvas.style.setProperty("outline-style", previousOutlineStyle, previousOutlinePriority);
    else canvas.style.removeProperty("outline-style");
  };
  const keyboard = options.keyboard.bindLocal(canvas, (event) => ({
    // Editable widgets are not supported by this initial presentation host.
    inText: false,
    inLocalControl:
      tree?.focus !== null &&
      tree?.focus !== undefined &&
      tree.scene.has(tree.focus) &&
      interactionKeyIsLocal(tree.scene.get(tree.focus).state.interactions, event.key),
  }));
  let browser: ReturnType<typeof createBrowserUiServices>;
  try {
    browser = createBrowserUiServices(canvas, {
      keyboard,
      fonts: {
        ready: (families) => {
          return promiseFrom(() => {
            for (const family of families)
              if (!options.fonts.stacks[family])
                throw new Error(`Canvas font is unavailable: ${family}`);
          });
        },
      },
    });
  } catch (error) {
    try {
      keyboard.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Canvas UI environment construction failed");
    }
    throw error;
  }
  const palette = { ...browser.services.preferences.read().palette };
  const invalidate = () => {
    syncPointerCursor();
    syncFocusOutline();
    if (disposed || contextLost || cancelFrame) return;
    cancelFrame = browser.services.scheduler.frame(() => {
      cancelFrame = null;
      if (surface) {
        // False when observing the root retired it; its unmount clears
        // `tree`, so the next frame draws whatever is mounted then.
        if (!renderer.drawSurface(target, tree ? [tree] : []).drawn) invalidate();
        else {
          presentation?.present();
          if (tree?.visible && tree.painter.animating) invalidate();
        }
      }
    });
  };
  const renderer = new (class extends SkiaWidgetRenderer {
    override mount(...args: Parameters<SkiaWidgetRenderer["mount"]>): SkiaTree {
      const mounted = super.mount(...args);
      tree = mounted;
      return mounted;
    }
    override apply(...args: Parameters<SkiaWidgetRenderer["apply"]>): boolean {
      // A batch that repeats the values a node holds draws no frame.
      const changed = super.apply(...args);
      if (changed) invalidate();
      return changed;
    }
    override readInputAvailability(
      ...args: Parameters<SkiaWidgetRenderer["readInputAvailability"]>
    ): ReturnType<SkiaWidgetRenderer["readInputAvailability"]> {
      const realized = super.readInputAvailability(...args);
      const attached = realized.attached && canvas.isConnected;
      if (!attached) return { attached, displayed: false };
      const presented =
        typeof canvas.checkVisibility === "function"
          ? canvas.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })
          : canvas.getClientRects().length > 0;
      return { attached, displayed: realized.displayed && presented };
    }
    override requestFocus(...args: Parameters<SkiaWidgetRenderer["requestFocus"]>) {
      const [owner, request] = args;
      const owns = () => {
        if (disposed || owner.stopped || !owner.visible || !owner.active) return false;
        try {
          return this.tree(owner.scene.rootId) === owner;
        } catch {
          return false;
        }
      };
      if (!owns()) return "rejected" as const;
      if (request.id !== null) {
        const previous = owner.focus;
        canvas.focus({ preventScroll: request.preventScroll ?? true });
        if (!owns() || document.activeElement !== canvas) return "rejected" as const;
        if (owner.focus !== previous)
          return owner.focus === request.id ? ("confirmed" as const) : ("rejected" as const);
      } else if (request.releaseId === undefined && document.activeElement === canvas) {
        const previous = owner.focus;
        canvas.blur();
        if (document.activeElement === canvas) return "rejected" as const;
        if (owner.focus !== null && owner.focus !== previous) return "rejected" as const;
      }
      const result = super.requestFocus(owner, request);
      invalidate();
      return result;
    }
    override unmount(...args: Parameters<SkiaWidgetRenderer["unmount"]>): void {
      super.unmount(...args);
      if (tree === args[0]) tree = null;
      invalidate();
    }
  })("broker");
  const target: SkiaTarget = {
    kit,
    text,
    palette,
    get colorScheme() {
      return browser.services.preferences.read().colorScheme;
    },
    get surface() {
      if (!surface) throw new Error("Canvas surface is unavailable");
      return surface;
    },
    get scale() {
      return browser.services.geometry.read().scale;
    },
    get environment() {
      const geometry = browser.services.geometry.read();
      return {
        typography: WINDOW_TYPOGRAPHY,
        metrics: {
          viewportWidth: geometry.width,
          viewportHeight: geometry.height,
          containingWidth: geometry.width,
          containingHeight: geometry.height,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      };
    },
    assets: browser.services.assets,
    clock: browser.services.scheduler,
    get reducedMotion() {
      return browser.services.preferences.read().reducedMotion;
    },
    invalidate,
    printWidget(id, options) {
      if (disposed || !tree || tree.stopped || !surface || !presentation)
        throw new Error("Canvas surface is unavailable");
      const scale = browser.services.geometry.read().scale;
      if (!renderer.drawSurface({ kit, surface, scale, palette }, [tree]).drawn)
        throw new Error("Canvas content changed while printing; try again");
      presentation.present();
      const rect = tree.visualRect(id);
      const crop = canvasPrintCrop(rect, canvas, scale);
      if (!crop) throw new Error("Widget is outside the canvas");
      const { sx, sy, sw, sh } = crop;
      const snapshot = canvas.ownerDocument.createElement("canvas");
      snapshot.width = sw;
      snapshot.height = sh;
      snapshot.style.width = `${String(Math.max(1, Math.round(crop.cssWidth)))}px`;
      snapshot.style.height = `${String(Math.max(1, Math.round(crop.cssHeight)))}px`;
      const context = snapshot.getContext("2d");
      if (!context) throw new Error("Canvas print requires a 2d context");
      context.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      printCanvasSnapshot(snapshot, options);
    },
  };
  const resize = () => {
    if (contextLost || disposed) return;
    const { width, height, scale } = browser.services.geometry.read();
    const pixelsWide = Math.max(1, Math.round(width * scale));
    const pixelsHigh = Math.max(1, Math.round(height * scale));
    if (surface && canvas.width === pixelsWide && canvas.height === pixelsHigh) {
      invalidate();
      return;
    }
    presentation?.dispose();
    presentation = null;
    surface = null;
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
    presentation = createCanvasPresentation(canvas, kit, options.presentation ?? "auto", {
      lost,
      restored,
    });
    surface = presentation.surface;
    invalidate();
  };
  const lost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    cancelFrame?.();
    cancelFrame = null;
  };
  const restored = () => {
    if (disposed) return;
    // Restored WebGL contexts invalidate every old GPU resource.
    presentation?.dispose();
    presentation = null;
    surface = null;
    contextLost = false;
    resize();
  };
  const modifiers = (event: MouseEvent | KeyboardEvent) => ({
    shift: event.shiftKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    meta: event.metaKey,
  });
  const position = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) * canvas.clientWidth) / rect.width,
      y: ((event.clientY - rect.top) * canvas.clientHeight) / rect.height,
    };
  };
  const pointer = (event: PointerEvent) => {
    if (disposed || !tree) return;
    if (event.type === "lostpointercapture" && !captures.has(event.pointerId)) return;
    const type =
      event.type === "pointerdown"
        ? "down"
        : event.type === "pointerup"
          ? "up"
          : event.type === "pointercancel" || event.type === "lostpointercapture"
            ? "cancel"
            : "move";
    const streamCapture =
      type === "down"
        ? requestCanvasPointerStreamCapture(canvas, event.pointerId)
        : event.type === "lostpointercapture"
          ? "lost"
          : captures.has(event.pointerId)
            ? "confirmed"
            : undefined;
    if (type === "down" && streamCapture === "confirmed") captures.add(event.pointerId);
    let failed = true;
    try {
      const delivered = renderer.pointer(tree, {
        type,
        ...position(event),
        pointerId: event.pointerId,
        button: event.button,
        buttons: event.buttons,
        primary: event.isPrimary,
        pressure: event.pressure,
        pointerType:
          event.pointerType === "mouse" ||
          event.pointerType === "touch" ||
          event.pointerType === "pen"
            ? event.pointerType
            : "unknown",
        modifiers: modifiers(event),
        streamCapture,
      });
      failed = false;
      if (delivered.nativeDefault === "suppress") event.preventDefault();
      if (delivered.response.type === "stop-propagation") event.stopPropagation();
      if (delivered.response.type === "consume") event.stopPropagation();
    } finally {
      if (type === "up" || type === "cancel" || failed) {
        // Delete first so a synchronous lostpointercapture caused by release is
        // recognized as the echo of this terminal cleanup.
        const retained = captures.delete(event.pointerId);
        if (retained)
          try {
            canvas.releasePointerCapture(event.pointerId);
          } catch {
            // The stream is already terminal; host capture may have been lost
            // reentrantly before the explicit release.
          }
      }
      invalidate();
    }
  };
  const pointerLeave = (event: PointerEvent) => {
    const observed = tree;
    if (disposed || !observed) return;
    if (renderer.pointerLeave(observed, event.pointerId)) invalidate();
  };
  const wheel = (event: WheelEvent) => {
    if (disposed || !tree) return;
    if (
      renderer.wheel(tree, {
        ...position(event),
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        unit: event.deltaMode === 1 ? "line" : event.deltaMode === 2 ? "page" : "pixel",
        lineStep: 16,
        modifiers: modifiers(event),
      })
    )
      event.preventDefault();
    invalidate();
  };
  const blur = () => {
    if (tree && !tree.stopped) renderer.observeHostBlur(tree);
    invalidate();
  };
  const focus = () => {
    invalidate();
  };
  const release = () => {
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
    attempt(syncPointerCursor);
    attempt(syncFocusOutline);
    if (cancelFrame) attempt(cancelFrame);
    cancelFrame = null;
    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ] as const)
      attempt(() => {
        canvas.removeEventListener(type, pointer);
      });
    attempt(() => {
      canvas.removeEventListener("pointerleave", pointerLeave);
    });
    attempt(() => {
      canvas.removeEventListener("wheel", wheel);
    });
    attempt(() => {
      canvas.removeEventListener("blur", blur);
    });
    attempt(() => {
      canvas.removeEventListener("focus", focus);
    });
    for (const id of captures)
      attempt(() => {
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      });
    captures.clear();
    attempt(() => {
      canvas.style.touchAction = previousTouchAction;
    });
    const ownedPresentation = presentation;
    presentation = null;
    if (ownedPresentation)
      attempt(() => {
        ownedPresentation.dispose();
      });
    surface = null;
    attempt(() => {
      text.dispose();
    });
    attempt(browser.dispose.bind(browser));
    attempt(() => {
      if (previousTabIndex === null) canvas.removeAttribute("tabindex");
      else canvas.setAttribute("tabindex", previousTabIndex);
    });
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Canvas UI environment disposal failed");
  };
  const environment = new UiEnvironment(
    browser.services,
    (root, owner) => {
      if (tree)
        throw new Error(
          "This canvas host supports one root; use a desktop host for multiple roots",
        );
      const mount = root._mountAsRoot(renderer, target, owner);
      root._selectInputLead(true);
      invalidate();
      return mount;
    },
    release,
  );
  try {
    environment.own(browser.services.geometry.subscribe(resize));
    environment.own(
      browser.services.preferences.subscribe(() => {
        Object.assign(palette, browser.services.preferences.read().palette);
        if (tree)
          renderer.observeProgressMotion(tree, browser.services.preferences.read().reducedMotion);
        invalidate();
      }),
    );
    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ] as const)
      canvas.addEventListener(type, pointer);
    canvas.addEventListener("pointerleave", pointerLeave);
    canvas.addEventListener("wheel", wheel, { passive: false });
    canvas.addEventListener("blur", blur);
    canvas.addEventListener("focus", focus);
    resize();
    return environment;
  } catch (error) {
    environment.dispose();
    throw error;
  }
}
