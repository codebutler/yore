import { bindDomInputOwner } from "./input-owner.ts";
// Browser dialog realization. Native hosts are kept below the semantic shell.

import type { Dispose, KeyboardRegistrationPort, KeyHandler } from "../../keyboard.ts";
import {
  captureWindow,
  disposeWindowHost,
  setWindowHostAlpha,
  setWindowHostBitmapFrozen,
  setWindowHostSkipped,
  windowEffectsCompositor,
  windowHostOf,
} from "./compositor.ts";
import { viewport, onViewportResize } from "../../viewport.ts";
import { modalFrameLayout, MODAL_BACKDROP_OPACITY, SHEET_DIM_OPACITY } from "../dialog-layout.ts";
import { type WindowHandle } from "./window.ts";
import { sheetGlueRects, sheetLayout } from "../sheet-layout.ts";
import { BASE_DURATION as GENIE_MS, runGenie } from "./window-effects-genie.ts";

const DIALOG_HOST_CSS = `
.yore-modal-host {
  position: fixed;
  inset: 0;
  z-index: var(--z-dialog);
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  max-width: none;
  max-height: none;
  overflow: visible;
}
.yore-modal-host .yore-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, ${MODAL_BACKDROP_OPACITY});
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.yore-modal-host.open .yore-modal-backdrop { opacity: 1; }
.yore-modal-host.closing .yore-modal-backdrop { opacity: 0; }
.yore-dialog-sheet-dim {
  position: absolute;
  background: rgb(var(--c-fg) / ${SHEET_DIM_OPACITY});
  opacity: 0;
  transition: opacity 140ms ease-out;
  pointer-events: auto;
}
.yore-dialog-sheet-dim.open { opacity: 1; }
.yore-dialog-sheet-dim.closing { opacity: 0; }
`;

const SHEET_SLIDE_MS = 180;
const sheetSlideTokens = new WeakMap<WindowHandle, object>();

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
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function snapshotOpaqueRatio(canvas: HTMLCanvasElement | null | undefined): number {
  if (!canvas?.width || !canvas.height) return 0;
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let opaque = 0;
  const step = 16;
  for (let i = 3; i < data.length; i += step) if (data[i] > 8) opaque++;
  return opaque / (data.length / step);
}

function invalidateElementImage(el: HTMLElement): void {
  const prev = el.style.contain;
  el.style.contain = prev === "none" ? "strict" : "none";
  void el.offsetHeight;
  if (prev) el.style.contain = prev;
  else el.style.removeProperty("contain");
}

function titlebarHeight(frame: WindowHandle): number {
  return frame._platformElement().querySelector<HTMLElement>(".yore-titlebar")?.offsetHeight ?? 0;
}

function cancelSheetSlide(frame: WindowHandle): void {
  sheetSlideTokens.delete(frame);
}

/** Open: get out of the way fast, then settle. Close must use the time-reverse
 *  (`easeInCubic`) or the parent lurches home while the sheet is still large. */
function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}
function easeInCubic(t: number): number {
  return t * t * t;
}

function slideFrame(
  frame: WindowHandle,
  left: number,
  top: number,
  duration: number,
  ease: (t: number) => number = easeOutCubic,
): void {
  const from = frame.liveFrame();
  const started = performance.now();
  const token = {};
  sheetSlideTokens.set(frame, token);
  const step = (now: number) => {
    if (sheetSlideTokens.get(frame) !== token) return;
    const t = Math.min(1, (now - started) / Math.max(1, duration));
    applySlideFrame(frame, from, left, top, ease(t));
    if (t < 1) requestAnimationFrame(step);
    else {
      frame.setFrame({ left, top });
      sheetSlideTokens.delete(frame);
    }
  };
  step(started);
}

function applySlideFrame(
  frame: WindowHandle,
  from: { left: number; top: number },
  left: number,
  top: number,
  eased: number,
): void {
  frame.setFrame({
    left: from.left + (left - from.left) * eased,
    top: from.top + (top - from.top) * eased,
  });
}

let dialogHostStyleSheet: CSSStyleSheet | null = null;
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

function ensureDialogHostStyles(): void {
  if (dialogHostStyleSheet) return;
  dialogHostStyleSheet = new CSSStyleSheet();
  dialogHostStyleSheet.replaceSync(DIALOG_HOST_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, dialogHostStyleSheet];
}

export interface DialogArea {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}
/** Opaque semantic host capability. Its native node never leaves this module. */
export class ModalHost {
  // Deliberately empty: the native node is held only in nativeHosts below.
}
const nativeHosts = new WeakMap<ModalHost, HTMLElement>();
export function modalHostElement(host: ModalHost): HTMLElement {
  const native = nativeHosts.get(host);
  if (!native) throw new Error("modal host is no longer realized");
  return native;
}
let areaProvider: () => DialogArea = () => {
  const size = viewport();
  return { top: 0, left: 0, right: size.width, bottom: size.height };
};
let modalOpen = 0;
let sheetOpen = 0;
export interface DialogPolicyState {
  readonly modalOpen: boolean;
  readonly sheetOpen: boolean;
  readonly modalPolicyCount: number;
  readonly sheetPolicyCount: number;
}
export function dialogPolicyState(): DialogPolicyState {
  return {
    modalOpen: modalOpen > 0,
    sheetOpen: sheetOpen > 0,
    modalPolicyCount: modalOpen,
    sheetPolicyCount: sheetOpen,
  };
}
export function setDialogWorkingAreaProvider(provider: () => DialogArea): void {
  areaProvider = provider;
}

export function createModalHost(): ModalHost {
  ensureDialogHostStyles();
  const host = document.createElement("div");
  host.className = "yore-modal-host";
  const backdrop = document.createElement("div");
  backdrop.className = "yore-modal-backdrop";
  host.append(backdrop);
  document.body.append(host);
  const capability = new ModalHost();
  nativeHosts.set(capability, host);
  return capability;
}

export type ModalKeyboardRegistration = Pick<KeyboardRegistrationPort, "push">;

/** Exact legacy registration owned by one realized modal lifetime. */
export function registerModalDismissKeyboard(
  keyboard: ModalKeyboardRegistration,
  onDismiss?: () => void,
): Dispose {
  const dismiss: KeyHandler = (event) => {
    if (event.key !== "Escape") return false;
    onDismiss?.();
    return true;
  };
  return keyboard.push("modal-host", dismiss);
}

export function hostModal(
  frame: WindowHandle,
  hostCapability: ModalHost,
  options: {
    readonly keyboard: ModalKeyboardRegistration;
    readonly fillWorkingArea?: boolean;
    readonly onDismiss?: () => void;
  },
): (() => void) & { dispose(): void; closed: Promise<void> } {
  const host = modalHostElement(hostCapability);
  const releaseInputOwner = bindDomInputOwner(host, frame._platformElement());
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
  let counted = false;
  let offEsc: Dispose | null = null;
  let offResize: Dispose | null = null;
  let listening = false;
  let finished = false;
  let prior: HTMLElement | null = null;
  const inerted: Array<{ node: HTMLElement; value: boolean }> = [];
  const center = () => {
    if (finished) return;
    const f = frame.frame(),
      a = areaProvider();
    frame.setFrame(modalFrameLayout(a, f, options.fillWorkingArea === true));
  };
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
    try {
      offResize?.();
    } catch (error) {
      failures.push(error);
    }
    offResize = null;
    if (raf !== null) {
      const owned = raf;
      raf = null;
      try {
        cancelAnimationFrame(owned);
      } catch (error) {
        failures.push(error);
      }
    }
    const releaseKeyboard = offEsc;
    offEsc = null;
    if (releaseKeyboard) {
      try {
        releaseKeyboard();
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
    const restore = prior;
    prior = null;
    if (restore?.isConnected && !restore.inert) {
      try {
        restore.focus();
      } catch (error) {
        failures.push(error);
      }
    }
    if (counted) {
      counted = false;
      modalOpen = Math.max(0, modalOpen - 1);
    }
    if (mode === "rollback") {
      try {
        remove();
      } catch (error) {
        failures.push(error);
      }
    } else {
      try {
        host.classList.add("closing");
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

  try {
    center();
    offResize = onViewportResize(center);
    raf = requestAnimationFrame(() => {
      raf = null;
      if (finished) return;
      center();
      if (!finished) host.classList.add("open");
    });
    modalOpen++;
    counted = true;
    prior = document.activeElement as HTMLElement | null;
    for (const child of document.body.children) {
      const node = child as HTMLElement;
      if (node === host) continue;
      inerted.push({ node, value: node.inert });
      node.inert = true;
    }
    offEsc = registerModalDismissKeyboard(options.keyboard, options.onDismiss);
    host.addEventListener("mousedown", down);
    listening = true;
  } catch (error) {
    const failures = release("rollback");
    if (!failures.length) throw error;
    throw new AggregateError([error, ...failures], "Modal host construction failed");
  }

  const close = () => {
    const failures = release("close");
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Modal host teardown failed");
  };
  return Object.assign(close, {
    closed,
    dispose() {
      const failures = release("rollback");
      try {
        remove();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Modal host disposal failed");
    },
  });
}
export function attachSheet(
  frame: WindowHandle,
  parent: WindowHandle,
  options: {
    onDismiss?: () => void;
    parentZIndex: () => number;
    genieEnabled: () => boolean;
    visibleCurrent: () => boolean;
  },
): SheetAttachment {
  ensureDialogHostStyles();
  const nativeParent = parent._platformElement(),
    nativeFrame = frame._platformElement();
  const dim = document.createElement("div");
  dim.className = "yore-dialog-sheet-dim";
  const releaseInputOwner = bindDomInputOwner(dim, nativeFrame);
  sheetOpen++;
  const parentHost = windowHostOf(nativeParent) ?? nativeParent;
  (parentHost.parentNode ?? document.body).insertBefore(dim, parentHost.nextSibling);
  nativeFrame.classList.add("yore-dialog-sheet");
  // Invisible → settle → prime genie → overlay up (live still alpha 0) →
  // genie reveals. `.visible` sets `--yore-win-alpha: 1`, which
  // `stepHostAlpha` interpolates as a second animation. Pin 0 so the live
  // sheet sits in the tree, at the glued rect, contributing nothing until
  // the overlay has already drawn its first frame. Do not skip or hide
  // the host — skip is omit-from-composite, not "invisible", and waiting
  // until the warp ends to become visible hides the warp.
  const holdLiveHidden = () => {
    nativeFrame.style.setProperty("--yore-win-alpha", "0");
    setWindowHostAlpha(nativeFrame, 0);
  };
  if (options.genieEnabled() && windowEffectsCompositor.hostsEnabled()) {
    const sized = frame.frame();
    if (!(sized.width > 1) || !(sized.height > 1)) {
      const computed = getComputedStyle(nativeFrame);
      const width = parseFloat(computed.width);
      const height = parseFloat(computed.height);
      if (width > 1 && height > 1) frame.setFrame({ width, height });
    }
    holdLiveHidden();
    sheetDbg("hold invisible", frame.frame());
  }
  const body = nativeParent.querySelector<HTMLElement>(".yore-window-body");
  acquireSheetBody(body);
  const down = () => options.onDismiss?.();
  dim.addEventListener("mousedown", down);
  requestAnimationFrame(() => dim.classList.add("open"));

  // A sheet remains visually joined to the bottom of its parent's titlebar.
  // If the pair does not fit, move the parent and restore its original
  // position when the sheet closes. This is the behavior the semantic
  // renderer migration accidentally dropped from the former sheet host.
  const original = parent.frame();
  const genieAtAttach = options.genieEnabled() && windowEffectsCompositor.hostsEnabled();
  const slideDuration = genieAtAttach
    ? windowEffectsCompositor.animationDuration(GENIE_MS)
    : SHEET_SLIDE_MS;
  let pendingParentTarget: { left: number; top: number } | null = null;
  let parentMovedByUser = false;
  const stopRestoringParent = parent.onGeomSettled(() => {
    parentMovedByUser = true;
    cancelSheetSlide(parent);
  });
  let parentSlideStarted = !genieAtAttach;
  let genieOwnsSlide = false;
  const startParentSlide = () => {
    if (parentSlideStarted) return;
    parentSlideStarted = true;
    const target = pendingParentTarget;
    if (target && !parentMovedByUser) slideFrame(parent, target.left, target.top, slideDuration);
  };
  let placedForWidth = 0;
  let placedForHeight = 0;
  const place = () => {
    const parentRect = parent.frame();
    const sheetRect = frame.frame();
    if (!parentRect.width || !parentRect.height || !sheetRect.width || !sheetRect.height) return;
    if (
      Math.abs(sheetRect.width - placedForWidth) < 0.5 &&
      Math.abs(sheetRect.height - placedForHeight) < 0.5
    )
      return;
    placedForWidth = sheetRect.width;
    placedForHeight = sheetRect.height;
    const layout = sheetLayout(original, sheetRect, areaProvider(), titlebarHeight(parent));
    if (
      !parent.flag("maximized") &&
      !parentMovedByUser &&
      (layout.parentLeft !== original.left || layout.parentTop !== original.top)
    ) {
      pendingParentTarget = { left: layout.parentLeft, top: layout.parentTop };
      if (parentSlideStarted && !genieOwnsSlide)
        slideFrame(parent, layout.parentLeft, layout.parentTop, slideDuration);
    }
  };

  let raf = 0;
  // Last glue geometry actually written. `setFrame` requests a host paint
  // unconditionally, so writing the same numbers every animation frame kept
  // the sheet host and the screen composite repainting for as long as the
  // sheet was open (measured on its own, with the drawChild loop already
  // fixed: 124 sheet-host paints in 124 idle frames). Only write when the
  // parent moved, the sheet resized, or the z-order changed.
  let applied: {
    left: number;
    top: number;
    dimZIndex: number;
    parentLeft: number;
    parentTop: number;
    parentWidth: number;
    parentHeight: number;
  } | null = null;
  const pin = () => {
    if (!frame.isConnected() || !parent.isConnected()) {
      raf = 0;
      return;
    }
    place();
    const p = parent.frame(),
      s = frame.frame(),
      titleHeight = titlebarHeight(parent);
    const left = Math.round(p.left + p.width / 2 - s.width / 2);
    const top = Math.round(p.top + titleHeight);
    // Shared window policy already placed the sheet two slots above its
    // owner. The browser dim sits in the slot between them; writing the
    // parent's z-index onto the sheet would erase that semantic ordering.
    const dimZIndex = options.parentZIndex() + 1;
    const changed =
      !applied ||
      applied.left !== left ||
      applied.top !== top ||
      applied.dimZIndex !== dimZIndex ||
      applied.parentLeft !== p.left ||
      applied.parentTop !== p.top ||
      applied.parentWidth !== p.width ||
      applied.parentHeight !== p.height;
    if (changed) {
      frame.setFrame({ left, top });
      dim.style.left = `${p.left}px`;
      dim.style.top = `${p.top + titleHeight}px`;
      dim.style.width = `${p.width}px`;
      dim.style.height = `${Math.max(0, p.height - titleHeight)}px`;
      dim.style.zIndex = String(dimZIndex);
      applied = {
        left,
        top,
        dimZIndex,
        parentLeft: p.left,
        parentTop: p.top,
        parentWidth: p.width,
        parentHeight: p.height,
      };
    }
    if (frame.isConnected() && parent.isConnected()) raf = requestAnimationFrame(pin);
    else raf = 0;
  };
  pin();
  const parentObserver = new MutationObserver(() => {
    if (!parent.isConnected()) options.onDismiss?.();
  });
  parentObserver.observe(nativeParent.parentNode ?? document.body, { childList: true });

  const capturedSheetHost = windowHostOf(nativeFrame);
  const capturedParentHost = windowHostOf(nativeParent);
  const sheetIdentityCurrent = () =>
    frame.isConnected() && windowHostOf(nativeFrame) === capturedSheetHost;
  const parentCurrent = () =>
    parent.isConnected() && windowHostOf(nativeParent) === capturedParentHost;
  const identitiesCurrent = () => sheetIdentityCurrent() && parentCurrent();
  const glueRects = (size = frame.frame()) =>
    sheetGlueRects(parent.frame(), size, titlebarHeight(parent));
  const sheetRect = () => glueRects().sheet;
  const neckRect = () => glueRects().neck;
  const canGenie = () =>
    options.genieEnabled() &&
    options.visibleCurrent() &&
    windowEffectsCompositor.hostsEnabled() &&
    identitiesCurrent();
  const restoreNativePresentation = () => {
    if (!sheetIdentityCurrent()) return;
    nativeFrame.style.removeProperty("--yore-win-alpha");
    nativeFrame.style.visibility = "";
    nativeFrame.style.opacity = "";
    setWindowHostAlpha(nativeFrame, 1);
    setWindowHostBitmapFrozen(nativeFrame, false);
    setWindowHostSkipped(nativeFrame, false);
  };
  const shouldRestoreParent = () => {
    if (!pendingParentTarget || parentMovedByUser || parent.flag("maximized")) return false;
    if (sheetSlideTokens.has(parent)) return true;
    const current = parent.frame();
    return (
      Math.abs(current.left - pendingParentTarget.left) < 1 &&
      Math.abs(current.top - pendingParentTarget.top) < 1
    );
  };

  let tearingDown = false;
  let dismissal: Promise<boolean> | null = null;
  let appearing: Promise<void> | null = null;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    releaseInputOwner();
    parentObserver.disconnect();
    stopRestoringParent();
    cancelSheetSlide(parent);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    dim.removeEventListener("mousedown", down);
    releaseSheetBody(body);
    dim.remove();
    if (sheetIdentityCurrent()) {
      restoreNativePresentation();
      disposeWindowHost(nativeFrame);
    }
    sheetOpen = Math.max(0, sheetOpen - 1);
  };
  const appear = (): Promise<void> => {
    if (appearing) return appearing;
    appearing = (async () => {
      const sized = sheetRect();
      if (!(sized.width > 1) || !(sized.height > 1)) {
        const computed = getComputedStyle(nativeFrame);
        const width = parseFloat(computed.width);
        const height = parseFloat(computed.height);
        if (width > 1 && height > 1) {
          frame.setFrame({ width, height });
          pin();
          await nextFrame();
        }
      }
      sheetDbg("appear", {
        canGenie: canGenie(),
        genieEnabled: options.genieEnabled(),
        visible: options.visibleCurrent(),
        hosts: windowEffectsCompositor.hostsEnabled(),
        identities: identitiesCurrent(),
        parentFrame: parent.frame(),
        parentGbc: parent.screenRect(),
        sheetAuthored: sheetRect(),
        sheetGbc: frame.screenRect(),
        neck: neckRect(),
      });
      if (!canGenie()) {
        restoreNativePresentation();
        if (identitiesCurrent() && options.visibleCurrent()) startParentSlide();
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
        snapshot = await captureWindow(nativeFrame, { rect: sheetRect() }).catch(() => null);
        opaqueRatio = snapshotOpaqueRatio(snapshot?.canvas);
        const host = windowHostOf(nativeFrame);
        sheetDbg("appear capture", {
          attempt,
          opaqueRatio,
          parent: host?.parentElement?.id ?? null,
          snapshot: snapshot
            ? { width: snapshot.canvas.width, height: snapshot.canvas.height, rect: snapshot.rect }
            : null,
          canGenie: canGenie(),
        });
        if (snapshot && opaqueRatio > 0.05) break;
      }
      if (!snapshot || opaqueRatio <= 0.05 || !canGenie()) {
        restoreNativePresentation();
        if (identitiesCurrent() && options.visibleCurrent()) startParentSlide();
        return;
      }
      const duration = slideDuration;
      const warped = await runGenie(nativeFrame, neckRect, "restore", {
        snapshot,
        rect: sheetRect,
        duration,
        neck: "top",
        onPrimed: () => {
          parentSlideStarted = true;
          genieOwnsSlide = true;
          cancelSheetSlide(parent);
        },
        onFrame: (raw) => {
          const target = pendingParentTarget;
          if (!target || parentMovedByUser || parent.flag("maximized")) return;
          applySlideFrame(parent, original, target.left, target.top, easeOutCubic(raw));
        },
        onBeforeFinish: () => {
          const target = pendingParentTarget;
          if (target && !parentMovedByUser && !parent.flag("maximized"))
            parent.setFrame({ left: target.left, top: target.top });
        },
        onFinish: () => {
          if (identitiesCurrent()) {
            pin();
            restoreNativePresentation();
          }
        },
      }).catch(() => false);
      sheetDbg("appear genie", { warped });
      genieOwnsSlide = false;
      if (!warped) {
        parentSlideStarted = false;
        startParentSlide();
        restoreNativePresentation();
      }
    })();
    return appearing;
  };
  const performDismiss = async (requestHide: () => SheetHideReceipt | null): Promise<boolean> => {
    if (finished) return true;
    if (tearingDown) return false;
    tearingDown = true;
    await appearing?.catch(() => {});
    if (!identitiesCurrent()) {
      finish();
      return true;
    }
    const useGenie = canGenie();
    const capturedRect = sheetRect();
    sheetDbg("dismiss", {
      useGenie,
      visible: options.visibleCurrent(),
      hosts: windowEffectsCompositor.hostsEnabled(),
      identities: identitiesCurrent(),
      sheet: capturedRect,
    });
    const snapshot = useGenie
      ? await captureWindow(nativeFrame, { rect: capturedRect }).catch(() => null)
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
    parentObserver.disconnect();
    dim.removeEventListener("mousedown", down);
    const restoreParent = shouldRestoreParent();
    const canRestoreParent = () => restoreParent && !parentMovedByUser && !parent.flag("maximized");
    cancelSheetSlide(parent);
    dim.classList.add("closing");
    if (snapshot && identitiesCurrent()) {
      nativeFrame.style.visibility = "hidden";
      setWindowHostSkipped(nativeFrame, true);
      const closeDuration = windowEffectsCompositor.animationDuration(GENIE_MS);
      const liveCloseRect = () => glueRects(capturedRect).sheet;
      const parked = parent.liveFrame();
      const warped = await runGenie(nativeFrame, neckRect, "minimize", {
        snapshot,
        rect: liveCloseRect,
        duration: closeDuration,
        neck: "top",
        onPrimed: () => {
          genieOwnsSlide = true;
          cancelSheetSlide(parent);
        },
        onFrame: (raw) => {
          if (canRestoreParent())
            applySlideFrame(parent, parked, original.left, original.top, easeInCubic(raw));
        },
        onBeforeFinish: () => {
          if (canRestoreParent()) parent.setFrame({ left: original.left, top: original.top });
        },
      }).catch(() => false);
      genieOwnsSlide = false;
      if (!warped && canRestoreParent()) {
        slideFrame(parent, original.left, original.top, SHEET_SLIDE_MS, easeInCubic);
        await new Promise<void>((resolve) => setTimeout(resolve, SHEET_SLIDE_MS));
        if (canRestoreParent()) parent.setFrame({ left: original.left, top: original.top });
      }
    } else {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (canRestoreParent())
        slideFrame(parent, original.left, original.top, SHEET_SLIDE_MS, easeInCubic);
      nativeFrame.style.opacity = "0";
      await new Promise<void>((resolve) => setTimeout(resolve, SHEET_SLIDE_MS));
      if (canRestoreParent()) parent.setFrame({ left: original.left, top: original.top });
    }
    if (receipt.current() || !frame.isConnected() || !parent.isConnected()) {
      finish();
      return true;
    }
    tearingDown = false;
    restoreNativePresentation();
    dim.classList.remove("closing");
    dim.classList.add("open");
    dim.addEventListener("mousedown", down);
    parentObserver.observe(nativeParent.parentNode ?? document.body, { childList: true });
    if (!raf) pin();
    return false;
  };
  const dismiss = (requestHide: () => SheetHideReceipt | null): Promise<boolean> => {
    if (dismissal) return dismissal;
    dismissal = performDismiss(requestHide).finally(() => {
      if (!finished && !tearingDown) dismissal = null;
    });
    return dismissal;
  };
  return {
    appear,
    dismiss,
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

export interface SheetAttachment {
  setVisible(visible: boolean): void;
  dispose(): void;
  appear(): Promise<void>;
  dismiss(requestHide: () => SheetHideReceipt | null): Promise<boolean>;
}
