// Browser dialog realization. Native hosts are kept below the semantic shell.

import { pushKeyboardHandler } from "../keyboard.ts";
import { disposeWindowHost, windowHostOf } from "../compositor.ts";
import { viewport } from "../viewport.ts";
import { type WindowHandle } from "../window.ts";
import { sheetLayout } from "./sheet-layout.ts";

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
  background: rgba(0, 0, 0, 0.35);
  opacity: 0;
  transition: opacity 120ms ease-out;
}
.yore-modal-host.open .yore-modal-backdrop { opacity: 1; }
.yore-modal-host.closing .yore-modal-backdrop { opacity: 0; }
.yore-dialog-sheet-dim {
  position: absolute;
  background: rgb(var(--c-fg) / 0.18);
  opacity: 0;
  transition: opacity 140ms ease-out;
  pointer-events: auto;
}
.yore-dialog-sheet-dim.open { opacity: 1; }
.yore-dialog-sheet-dim.closing { opacity: 0; }
.yore-window.yore-dialog-sheet {
  position: absolute;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px);
}
.yore-window.yore-dialog-sheet yore-titlebar { display: none !important; }
`;

const SHEET_SLIDE_MS = 180;
const sheetSlideTokens = new WeakMap<WindowHandle, object>();

function titlebarHeight(frame: WindowHandle): number {
  return frame._platformElement().querySelector<HTMLElement>("yore-titlebar")?.offsetHeight ?? 0;
}

function cancelSheetSlide(frame: WindowHandle): void {
  sheetSlideTokens.delete(frame);
}

function slideFrame(frame: WindowHandle, left: number, top: number, duration: number): void {
  const from = frame.liveFrame();
  const started = performance.now();
  const token = {};
  sheetSlideTokens.set(frame, token);
  const step = (now: number) => {
    if (sheetSlideTokens.get(frame) !== token) return;
    const t = Math.min(1, (now - started) / Math.max(1, duration));
    const eased = 1 - Math.pow(1 - t, 3);
    frame.setFrame({
      left: from.left + (left - from.left) * eased,
      top: from.top + (top - from.top) * eased,
    });
    if (t < 1) requestAnimationFrame(step);
    else {
      frame.setFrame({ left, top });
      sheetSlideTokens.delete(frame);
    }
  };
  step(started);
}

let dialogHostStyleSheet: CSSStyleSheet | null = null;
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
export function hostModal(
  frame: WindowHandle,
  hostCapability: ModalHost,
  options: { onDismiss?: () => void } = {},
): () => void {
  const host = modalHostElement(hostCapability);
  const center = () => {
    const f = frame.frame(),
      a = areaProvider();
    frame.setFrame({
      left: Math.max(a.left, (a.right - a.left - f.width) / 2 + a.left),
      top: Math.max(a.top, (a.bottom - a.top - f.height) / 2 + a.top),
    });
  };
  center();
  requestAnimationFrame(() => {
    center();
    host.classList.add("open");
  });
  modalOpen++;
  const prior = document.activeElement as HTMLElement | null;
  const inerted: Array<{ node: HTMLElement; value: boolean }> = [];
  for (const child of document.body.children) {
    const node = child as HTMLElement;
    if (node === host) continue;
    inerted.push({ node, value: node.inert });
    node.inert = true;
  }
  const offEsc = pushKeyboardHandler("modal-host", (event) => {
    if (event.key !== "Escape") return false;
    options.onDismiss?.();
    return true;
  });
  const down = (event: MouseEvent) => {
    const target = event.target;
    if (
      target === host ||
      (target instanceof Element && target.classList.contains("yore-modal-backdrop"))
    )
      options.onDismiss?.();
  };
  host.addEventListener("mousedown", down);
  return () => {
    offEsc();
    host.removeEventListener("mousedown", down);
    for (const entry of inerted) entry.node.inert = entry.value;
    if (prior?.isConnected && !prior.inert) prior.focus();
    modalOpen = Math.max(0, modalOpen - 1);
    host.classList.add("closing");
    setTimeout(() => host.remove(), 140);
  };
}
export function attachSheet(
  frame: WindowHandle,
  parent: WindowHandle,
  options: { onDismiss?: () => void } = {},
): () => Promise<void> {
  ensureDialogHostStyles();
  const nativeParent = parent._platformElement(),
    nativeFrame = frame._platformElement();
  const dim = document.createElement("div");
  dim.className = "yore-dialog-sheet-dim";
  sheetOpen++;
  const sheetFrame = windowHostOf(nativeFrame) ?? nativeFrame;
  (sheetFrame.parentNode ?? document.body).insertBefore(dim, sheetFrame);
  nativeFrame.classList.add("yore-dialog-sheet");
  const body = nativeParent.querySelector<HTMLElement>("yore-body");
  if (body) body.inert = true;
  const down = () => options.onDismiss?.();
  dim.addEventListener("mousedown", down);
  requestAnimationFrame(() => dim.classList.add("open"));

  // A sheet remains visually joined to the bottom of its parent's titlebar.
  // If the pair does not fit, move the parent and restore its original
  // position when the sheet closes. This is the behavior the semantic
  // renderer migration accidentally dropped from the former sheet host.
  const original = parent.frame();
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
    if (layout.parentLeft !== original.left || layout.parentTop !== original.top) {
      slideFrame(parent, layout.parentLeft, layout.parentTop, SHEET_SLIDE_MS);
    }
  };

  let raf = 0;
  const pin = () => {
    place();
    const p = parent.frame(),
      s = frame.frame(),
      titleHeight = titlebarHeight(parent);
    const left = Math.round(p.left + p.width / 2 - s.width / 2);
    const top = Math.round(p.top + titleHeight);
    const zIndex = Number.parseInt(parent.frameStyle().zIndex, 10) || 0;
    frame.setFrame({ left, top, zIndex });
    dim.style.left = `${p.left}px`;
    dim.style.top = `${p.top + titleHeight}px`;
    dim.style.width = `${p.width}px`;
    dim.style.height = `${Math.max(0, p.height - titleHeight)}px`;
    dim.style.zIndex = String(zIndex);
    raf = requestAnimationFrame(pin);
  };
  pin();
  const parentObserver = new MutationObserver(() => {
    if (!parent.isConnected()) options.onDismiss?.();
  });
  parentObserver.observe(nativeParent.parentNode ?? document.body, { childList: true });

  let tearingDown = false;
  return () => {
    if (tearingDown) return Promise.resolve();
    tearingDown = true;
    parentObserver.disconnect();
    return new Promise<void>((resolve) => {
      if (raf) cancelAnimationFrame(raf);
      dim.removeEventListener("mousedown", down);
      if (body) body.inert = false;
      cancelSheetSlide(parent);
      slideFrame(parent, original.left, original.top, SHEET_SLIDE_MS);
      dim.classList.add("closing");
      nativeFrame.classList.remove("visible");
      nativeFrame.style.opacity = "0";
      setTimeout(() => {
        dim.remove();
        disposeWindowHost(nativeFrame);
        sheetOpen = Math.max(0, sheetOpen - 1);
        resolve();
      }, SHEET_SLIDE_MS);
    });
  };
}
