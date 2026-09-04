// Browser dialog realization. Native hosts are kept below the semantic shell.

import { pushKeyboardHandler } from "../keyboard.ts";
import { viewport } from "../viewport.ts";
import { type WindowHandle } from "../window.ts";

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
.yore-window.yore-dialog-sheet .yore-window-titlebar { display: none !important; }
`;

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
  (nativeFrame.parentNode ?? document.body).insertBefore(dim, nativeFrame);
  nativeFrame.classList.add("yore-dialog-sheet");
  const body = nativeParent.querySelector<HTMLElement>("yore-body");
  if (body) body.inert = true;
  const down = () => options.onDismiss?.();
  dim.addEventListener("mousedown", down);
  requestAnimationFrame(() => dim.classList.add("open"));
  let raf = 0;
  const pin = () => {
    const p = parent.frame(),
      s = frame.frame(),
      a = areaProvider();
    const left = Math.max(
      a.left + 12,
      Math.min(a.right - s.width - 12, p.left + (p.width - s.width) / 2),
    );
    const top = Math.max(a.top + 12, Math.min(a.bottom - s.height - 12, p.top + 28));
    frame.setFrame({ left, top });
    dim.style.left = `${p.left}px`;
    dim.style.top = `${p.top + 24}px`;
    dim.style.width = `${p.width}px`;
    dim.style.height = `${Math.max(0, p.height - 24)}px`;
    raf = requestAnimationFrame(pin);
  };
  pin();
  return () =>
    new Promise<void>((resolve) => {
      if (raf) cancelAnimationFrame(raf);
      dim.removeEventListener("mousedown", down);
      if (body) body.inert = false;
      dim.classList.add("closing");
      setTimeout(() => dim.remove(), 140);
      nativeFrame.classList.remove("yore-dialog-sheet");
      sheetOpen = Math.max(0, sheetOpen - 1);
      setTimeout(resolve, 180);
    });
}
