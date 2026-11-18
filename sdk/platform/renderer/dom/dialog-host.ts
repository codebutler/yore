import { bindDomInputOwner } from "./input-owner.ts";
// Browser realization of a modal or sheet: the backdrop (with its fade), the
// inert block that realizes the shared modality decision, and the sheet genie.
// Where things go, z, Escape and focus are the shared policy's
// (sdk/system/windows/internal/transient-window-presentation.ts); this module
// decides none of them.

import { Z_LAYERS } from "../../z-bands.ts";
import {
  captureWindow,
  disposeWindowHost,
  invalidateHostedDescendant,
  setWindowHostAlpha,
  setWindowHostBitmapFrozen,
  setWindowHostSkipped,
  windowEffectsCompositor,
  windowHostOf,
} from "./compositor.ts";
import {
  MODAL_BACKDROP_FADE_MS,
  MODAL_BACKDROP_OPACITY,
  SHEET_DIM_FADE_MS,
  SHEET_DIM_OPACITY,
} from "../dialog-layout.ts";
import { cssColor } from "./css-color.ts";
import { type WindowHandle } from "./window.ts";
import { SHEET_SLIDE_MS } from "../sheet-layout.ts";
import type {
  SheetMotion,
  TransientBackdropRect,
  WindowPresentationPeer,
} from "../transient-presentation-contract.ts";
import { BASE_DURATION as GENIE_MS, runGenie } from "./window-effects-genie.ts";

/** A modal's layer and backdrop, and a sheet's dim over its parent: their
 *  looks and fades written inline (`fadeIn`/`fadeOut` move the opacity the
 *  transition animates). The classes stay as markers for hit testing. */
const MODAL_HOST_STYLE = {
  position: "fixed",
  inset: "0",
  zIndex: String(Z_LAYERS.dialog),
  width: "100%",
  height: "100%",
  margin: "0",
  padding: "0",
  border: "0",
  background: "transparent",
  maxWidth: "none",
  maxHeight: "none",
  overflow: "visible",
} as const;
const MODAL_BACKDROP_STYLE = {
  position: "absolute",
  inset: "0",
  background: `rgb(0 0 0 / ${String(MODAL_BACKDROP_OPACITY)})`,
  opacity: "0",
  transition: `opacity ${String(MODAL_BACKDROP_FADE_MS)}ms ease-out`,
} as const;
// The dim has no CSS transition and never changes its opacity: it lives on
// the desktop's hosted screen, whose composite (html-in-canvas) draws the
// picture of the dim the browser last recorded. A CSS transition is never
// seen, and an opacity change is not re-recorded either (measured: opacity 1
// still drew the dim at its first, faded picture), so the dim was missing or
// half-faded and flickered as unrelated repaints caught it. `fadeDim` steps
// the background's own alpha instead, which re-records it, and damages the
// screen each step.
const SHEET_DIM_STYLE = {
  position: "absolute",
  background: cssColor({ token: "foreground", opacity: 0 }),
  pointerEvents: "auto",
} as const;

const dimLevels = new WeakMap<HTMLElement, number>();

/** Fade `dim` to `to` (0 clear, 1 the full dim) over SHEET_DIM_FADE_MS,
 *  ease-out, one step a frame. Returns a cancel. */
function fadeDim(dim: HTMLElement, to: 0 | 1): () => void {
  const from = dimLevels.get(dim) ?? 0;
  const start = performance.now();
  let frame = 0;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / SHEET_DIM_FADE_MS);
    const level = from + (to - from) * (1 - (1 - t) * (1 - t));
    dimLevels.set(dim, level);
    dim.style.background = cssColor({ token: "foreground", opacity: SHEET_DIM_OPACITY * level });
    invalidateHostedDescendant(dim);
    if (t < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(frame);
  };
}

// `localStorage["yore.sheets.debug"] = "1"` → appear/dismiss genie decisions.
let _sheetDbg: boolean | null = null;
function sheetDbgOn() {
  if (_sheetDbg === null) {
    try {
      _sheetDbg = localStorage.getItem("yore.sheets.debug") === "1";
    } catch {
      _sheetDbg = false;
    }
  }
  return _sheetDbg;
}
function sheetDbg(msg: string, data?: unknown) {
  if (sheetDbgOn()) console.log(`[sheets] ${msg}`, JSON.stringify(data ?? ""));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => {
      resolve();
    }),
  );
}

function snapshotOpaqueRatio(canvas: HTMLCanvasElement | null | undefined): number {
  if (!canvas?.width || !canvas.height) return 0;
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let opaque = 0;
  const step = 16;
  for (let i = 3; i < data.length; i += step) {
    const alpha = data[i];
    if (alpha !== undefined && alpha > 8) opaque++;
  }
  return opaque / (data.length / step);
}

function invalidateElementImage(el: HTMLElement): void {
  const prev = el.style.contain;
  el.style.contain = prev === "none" ? "strict" : "none";
  void el.offsetHeight;
  if (prev) el.style.contain = prev;
  else el.style.removeProperty("contain");
}

const sheetBodyInert = new WeakMap<HTMLElement, { count: number; original: boolean }>();

function acquireSheetBody(body: HTMLElement | null): void {
  if (!body) return;
  const owned = sheetBodyInert.get(body);
  if (owned) owned.count++;
  else sheetBodyInert.set(body, { count: 1, original: body.inert });
  body.inert = true;
}

function releaseSheetBody(body: HTMLElement | null): void {
  if (!body) return;
  const owned = sheetBodyInert.get(body);
  if (!owned) return;
  owned.count--;
  if (owned.count > 0) return;
  sheetBodyInert.delete(body);
  body.inert = owned.original;
}

function modalBackdrop(host: HTMLElement): HTMLElement {
  // The backdrop is the host's first child (createModalHost).
  return (host.children[0] as HTMLElement | undefined) ?? host;
}

/** Opaque semantic host capability. Its native node never leaves this module. */
// Keep the exported static constructor API and its identity.
// oxlint-disable-next-line typescript/no-extraneous-class
export class ModalHost {
  // Deliberately empty: the native node is held only in nativeHosts below.
}
const nativeHosts = new WeakMap<ModalHost, HTMLElement>();
export function modalHostElement(host: ModalHost): HTMLElement {
  const native = nativeHosts.get(host);
  if (!native) throw new Error("modal host is no longer realized");
  return native;
}

/** A screen modal's destination: a full-screen layer with its backdrop. */
export function createModalHost(): ModalHost {
  const host = document.createElement("div");
  host.className = "yore-modal-host";
  Object.assign(host.style, MODAL_HOST_STYLE);
  const backdrop = document.createElement("div");
  backdrop.className = "yore-modal-backdrop";
  Object.assign(backdrop.style, MODAL_BACKDROP_STYLE);
  host.append(backdrop);
  document.body.append(host);
  const capability = new ModalHost();
  nativeHosts.set(capability, host);
  return capability;
}

export interface ModalBackdrop {
  /** Put the backdrop at the shared rect. Its z is the host layer's. */
  place(rect: TransientBackdropRect): void;
  /** Fade the backdrop out; `closed` settles once the host is gone. */
  close(): void;
  readonly closed: Promise<void>;
  /** Remove at once. */
  dispose(): void;
}

/**
 * Realize a screen modal's backdrop in its host: fade it in, report a press
 * on it, and make everything else on the page inert (the browser's form of
 * the window system's screen-modal block).
 */
export function hostModal(
  frame: WindowHandle,
  hostCapability: ModalHost,
  options: { readonly onDismiss?: () => void },
): ModalBackdrop {
  const host = modalHostElement(hostCapability);
  const releaseInputOwner = bindDomInputOwner(host, frame._platformElement());
  const backdrop = host.querySelector<HTMLElement>(".yore-modal-backdrop");
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const remove = () => {
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
    try {
      host.remove();
    } finally {
      resolveClosed();
    }
  };
  let raf: number | null = null;
  let listening = false;
  let finished = false;
  const inerted: Array<{ node: HTMLElement; value: boolean }> = [];
  const down = (event: MouseEvent) => {
    const target = event.target;
    if (
      target === host ||
      (target instanceof Element && target.classList.contains("yore-modal-backdrop"))
    )
      options.onDismiss?.();
  };

  const release = (mode: "rollback" | "close"): unknown[] => {
    if (finished) return [];
    finished = true;
    releaseInputOwner();
    const failures: unknown[] = [];
    if (raf !== null) {
      const owned = raf;
      raf = null;
      try {
        cancelAnimationFrame(owned);
      } catch (error) {
        failures.push(error);
      }
    }
    if (listening) {
      listening = false;
      try {
        host.removeEventListener("mousedown", down);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const entry of inerted.splice(0)) {
      try {
        entry.node.inert = entry.value;
      } catch (error) {
        failures.push(error);
      }
    }
    if (mode === "rollback") {
      try {
        remove();
      } catch (error) {
        failures.push(error);
      }
    } else {
      try {
        modalBackdrop(host).style.opacity = "0";
      } catch (error) {
        failures.push(error);
      }
      try {
        closeTimer = setTimeout(remove, 140);
      } catch (error) {
        failures.push(error);
        try {
          remove();
        } catch (removeError) {
          failures.push(removeError);
        }
      }
    }
    return failures;
  };
  const settle = (failures: unknown[], message: string) => {
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, message);
  };

  try {
    raf = requestAnimationFrame(() => {
      raf = null;
      if (!finished) modalBackdrop(host).style.opacity = "1";
    });
    for (const child of document.body.children) {
      const node = child as HTMLElement;
      if (node === host) continue;
      inerted.push({ node, value: node.inert });
      node.inert = true;
    }
    host.addEventListener("mousedown", down);
    listening = true;
  } catch (error) {
    const failures = release("rollback");
    if (!failures.length) throw error;
    throw new AggregateError([error, ...failures], "Modal host construction failed");
  }

  return {
    place(rect) {
      if (finished || !backdrop) return;
      backdrop.style.left = `${String(rect.left)}px`;
      backdrop.style.top = `${String(rect.top)}px`;
      backdrop.style.width = `${String(rect.width)}px`;
      backdrop.style.height = `${String(rect.height)}px`;
    },
    close: () => {
      settle(release("close"), "Modal host teardown failed");
    },
    closed,
    dispose() {
      const failures = release("rollback");
      try {
        remove();
      } catch (error) {
        failures.push(error);
      }
      settle(failures, "Modal host disposal failed");
    },
  };
}

/**
 * Realize a sheet: the dim over its parent's content (with its fade), the
 * parent body's inert block, and the genie, which steps the shared motion on
 * the mesh's clock. Without a genie it plays the shared slide.
 */
export function attachSheet(
  frame: WindowHandle,
  parent: WindowHandle,
  options: {
    onDismiss?: () => void;
    genie: () => boolean;
    visibleCurrent: () => boolean;
  },
): WindowPresentationPeer {
  const nativeParent = parent._platformElement(),
    nativeFrame = frame._platformElement();
  const dim = document.createElement("div");
  dim.className = "yore-dialog-sheet-dim";
  Object.assign(dim.style, SHEET_DIM_STYLE);
  const releaseInputOwner = bindDomInputOwner(dim, nativeFrame);
  const parentHost = windowHostOf(nativeParent) ?? nativeParent;
  (parentHost.parentNode ?? document.body).insertBefore(dim, parentHost.nextSibling);
  nativeFrame.classList.add("yore-dialog-sheet");
  const genieEnabled = () => options.genie() && windowEffectsCompositor.hostsEnabled();
  // Invisible → settle → prime genie → overlay up (live still alpha 0) →
  // genie reveals. Showing publishes presence alpha 1, which
  // `stepHostAlpha` interpolates as a second animation. Pin 0 so the live
  // sheet sits in the tree, at the glued rect, contributing nothing until
  // the overlay has already drawn its first frame. Do not skip or hide
  // the host — skip is omit-from-composite, not "invisible", and waiting
  // until the warp ends to become visible hides the warp.
  const holdLiveHidden = () => {
    nativeFrame.style.setProperty("--yore-win-alpha", "0");
    setWindowHostAlpha(nativeFrame, 0);
  };
  // A snapshot needs a laid-out size; read it from the browser's own layout.
  const sizeFromLayout = () => {
    const sized = frame.frame();
    if (sized.width > 1 && sized.height > 1) return false;
    const computed = getComputedStyle(nativeFrame);
    const width = parseFloat(computed.width);
    const height = parseFloat(computed.height);
    if (!(width > 1 && height > 1)) return false;
    frame.setFrame({ width, height });
    return true;
  };
  if (genieEnabled()) {
    sizeFromLayout();
    holdLiveHidden();
    sheetDbg("hold invisible", frame.frame());
  }
  const body = nativeParent.querySelector<HTMLElement>(".yore-window-body");
  acquireSheetBody(body);
  const down = () => options.onDismiss?.();
  dim.addEventListener("mousedown", down);
  let stopFade = fadeDim(dim, 1);
  const fade = (to: 0 | 1) => {
    stopFade();
    stopFade = fadeDim(dim, to);
  };

  const capturedSheetHost = windowHostOf(nativeFrame);
  const capturedParentHost = windowHostOf(nativeParent);
  const sheetIdentityCurrent = () =>
    frame.isConnected() && windowHostOf(nativeFrame) === capturedSheetHost;
  const parentCurrent = () =>
    parent.isConnected() && windowHostOf(nativeParent) === capturedParentHost;
  const identitiesCurrent = () => sheetIdentityCurrent() && parentCurrent();
  const canGenie = () => genieEnabled() && options.visibleCurrent() && identitiesCurrent();
  const restoreNativePresentation = () => {
    if (!sheetIdentityCurrent()) return;
    nativeFrame.style.removeProperty("--yore-win-alpha");
    nativeFrame.style.visibility = "";
    setWindowHostAlpha(nativeFrame, 1);
    setWindowHostBitmapFrozen(nativeFrame, false);
    setWindowHostSkipped(nativeFrame, false);
  };
  const genieDuration = () => windowEffectsCompositor.animationDuration(GENIE_MS);

  let tearingDown = false;
  let dismissal: Promise<boolean> | null = null;
  let appearing: Promise<void> | null = null;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    stopFade();
    releaseInputOwner();
    dim.removeEventListener("mousedown", down);
    releaseSheetBody(body);
    dim.remove();
    if (sheetIdentityCurrent()) {
      restoreNativePresentation();
      disposeWindowHost(nativeFrame);
    }
  };
  const appear = (motion: SheetMotion | null): Promise<void> => {
    if (appearing) return appearing;
    appearing = (async () => {
      const slide = () => {
        restoreNativePresentation();
        if (motion && identitiesCurrent() && options.visibleCurrent()) void motion.slide();
      };
      if (sizeFromLayout()) {
        motion?.step(0);
        await nextFrame();
      }
      sheetDbg("appear", {
        canGenie: canGenie(),
        genieEnabled: genieEnabled(),
        visible: options.visibleCurrent(),
        identities: identitiesCurrent(),
        parentFrame: parent.frame(),
        sheetAuthored: motion?.sheetRect(),
        neck: motion?.neck(),
      });
      if (!motion || !canGenie()) {
        slide();
        return;
      }
      holdLiveHidden();
      let snapshot: Awaited<ReturnType<typeof captureWindow>> = null;
      let opaqueRatio = 0;
      for (let attempt = 0; attempt < 6; attempt++) {
        if (attempt > 0) {
          invalidateElementImage(nativeFrame);
          await nextFrame();
        }
        snapshot = await captureWindow(nativeFrame, { rect: motion.sheetRect() }).catch(() => null);
        opaqueRatio = snapshotOpaqueRatio(snapshot?.canvas);
        sheetDbg("appear capture", { attempt, opaqueRatio, canGenie: canGenie() });
        if (snapshot && opaqueRatio > 0.05) break;
      }
      if (!snapshot || opaqueRatio <= 0.05 || !canGenie()) {
        slide();
        return;
      }
      const warped = await runGenie(motion.neck.bind(motion), "restore", {
        snapshot,
        rect: motion.sheetRect.bind(motion),
        duration: genieDuration(),
        neck: "top",
        onFrame: (raw) => {
          motion.step(raw);
        },
        onBeforeFinish: () => {
          motion.step(1);
        },
        onFinish: () => {
          if (identitiesCurrent()) restoreNativePresentation();
        },
      }).catch(() => false);
      sheetDbg("appear genie", { warped });
      if (!warped) slide();
    })();
    return appearing;
  };
  const performDismiss = async (
    requestHide: () => SheetHideReceipt | null,
    motion: SheetMotion | null,
  ): Promise<boolean> => {
    if (finished) return true;
    if (tearingDown) return false;
    tearingDown = true;
    await appearing?.catch(() => {});
    if (!identitiesCurrent()) {
      finish();
      return true;
    }
    const useGenie = !!motion && canGenie();
    sheetDbg("dismiss", { useGenie, visible: options.visibleCurrent() });
    const snapshot = useGenie
      ? await captureWindow(nativeFrame, { rect: motion.sheetRect() }).catch(() => null)
      : null;
    let receipt: SheetHideReceipt | null;
    try {
      receipt = requestHide();
    } catch (error) {
      tearingDown = false;
      restoreNativePresentation();
      throw error;
    }
    if (!receipt?.current() || receipt.visible) {
      tearingDown = false;
      restoreNativePresentation();
      return false;
    }
    dim.removeEventListener("mousedown", down);
    fade(0);
    // The dim fades over the slide's length whether or not the parent moves.
    const faded = new Promise<void>((resolve) => setTimeout(resolve, SHEET_SLIDE_MS));
    if (snapshot && motion && identitiesCurrent()) {
      nativeFrame.style.visibility = "hidden";
      setWindowHostSkipped(nativeFrame, true);
      const warped = await runGenie(motion.neck.bind(motion), "minimize", {
        snapshot,
        rect: motion.sheetRect.bind(motion),
        duration: genieDuration(),
        neck: "top",
        onFrame: (raw) => {
          motion.step(raw);
        },
        onBeforeFinish: () => {
          motion.step(1);
        },
      }).catch(() => false);
      if (!warped) await Promise.all([motion.slide(), faded]);
    } else {
      // The hidden frame's presence fades it out (window-presence.ts).
      await Promise.all([motion?.slide(), faded]);
    }
    if (receipt.current() || !frame.isConnected() || !parent.isConnected()) {
      finish();
      return true;
    }
    tearingDown = false;
    restoreNativePresentation();
    fade(1);
    dim.addEventListener("mousedown", down);
    return false;
  };
  return {
    backdrop(rect) {
      if (finished) return;
      dim.style.left = `${String(rect.left)}px`;
      dim.style.top = `${String(rect.top)}px`;
      dim.style.width = `${String(rect.width)}px`;
      dim.style.height = `${String(rect.height)}px`;
      dim.style.zIndex = String(rect.zIndex);
    },
    appear,
    dismiss(requestHide, motion) {
      if (dismissal) return dismissal;
      dismissal = performDismiss(requestHide, motion).finally(() => {
        if (!finished && !tearingDown) dismissal = null;
      });
      return dismissal;
    },
    dispose: finish,
    setVisible(visible) {
      dim.hidden = !visible;
    },
  };
}

export interface SheetHideReceipt {
  readonly visible: boolean;
  current(): boolean;
}
