// Per-window document policy state. These values belong to the application
// policy layer, not to the renderer-owned window element, so key them by the
// opaque WindowHandle and keep the DOM shape free of app expandos.

import type { WindowHandle } from "../../sdk/platform/window.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { nativeWindowHandle } from "./semantic-window.ts";

type WindowIdentity = WindowHandle | Window;

export interface WindowHistory {
  canUndo: () => boolean;
  undo: () => void;
  canRedo: () => boolean;
  redo: () => void;
}

export interface WindowRevert {
  enabled?: () => boolean;
  flush?: () => void | Promise<void>;
  apply?: () => void | Promise<void>;
}

export type WindowClosePrompt = () => Promise<boolean>;

interface WindowPolicyState {
  history: WindowHistory | null;
  revert: WindowRevert | null;
  closePrompt: WindowClosePrompt | null;
  docClickTimer: ReturnType<typeof setTimeout> | null;
  documentEdited: boolean;
  applyDocumentDirty: (() => Promise<void>) | null;
}

const policyByWindow = new WeakMap<WindowHandle, WindowPolicyState>();

function stateFor(handle: WindowHandle): WindowPolicyState {
  let state = policyByWindow.get(handle);
  if (!state) {
    state = {
      history: null,
      revert: null,
      closePrompt: null,
      docClickTimer: null,
      documentEdited: false,
      applyDocumentDirty: null,
    };
    policyByWindow.set(handle, state);
  }
  return state;
}

export function setWindowHistory(handle: WindowIdentity, history: WindowHistory | null): void {
  stateFor(nativeWindowHandle(handle)).history = history;
}

export function getWindowHistory(handle: WindowIdentity): WindowHistory | null {
  return policyByWindow.get(nativeWindowHandle(handle))?.history ?? null;
}

export function setWindowRevert(handle: WindowIdentity, revert: WindowRevert | null): void {
  stateFor(nativeWindowHandle(handle)).revert = revert;
}

export function getWindowRevert(handle: WindowIdentity): WindowRevert | null {
  return policyByWindow.get(nativeWindowHandle(handle))?.revert ?? null;
}

export function setWindowClosePrompt(
  handle: WindowIdentity,
  prompt: WindowClosePrompt | null,
): void {
  stateFor(nativeWindowHandle(handle)).closePrompt = prompt;
}

export function getWindowClosePrompt(handle: WindowIdentity): WindowClosePrompt | null {
  return policyByWindow.get(nativeWindowHandle(handle))?.closePrompt ?? null;
}

export function getWindowDocumentClickTimer(
  handle: WindowIdentity,
): ReturnType<typeof setTimeout> | null {
  return policyByWindow.get(nativeWindowHandle(handle))?.docClickTimer ?? null;
}

export function setWindowDocumentClickTimer(
  handle: WindowIdentity,
  timer: ReturnType<typeof setTimeout> | null,
): void {
  stateFor(nativeWindowHandle(handle)).docClickTimer = timer;
}

export function isWindowDocumentEdited(handle: WindowIdentity): boolean {
  return policyByWindow.get(nativeWindowHandle(handle))?.documentEdited ?? false;
}

export function setWindowDocumentEdited(handle: WindowIdentity, edited: boolean): void {
  stateFor(nativeWindowHandle(handle)).documentEdited = edited;
}

export function setWindowDocumentDirtyApplier(
  handle: WindowIdentity,
  apply: (() => Promise<void>) | null,
): void {
  stateFor(nativeWindowHandle(handle)).applyDocumentDirty = apply;
}

export function applyWindowDocumentDirty(handle: WindowIdentity): Promise<void> | null {
  return policyByWindow.get(nativeWindowHandle(handle))?.applyDocumentDirty?.() ?? null;
}

export function clearWindowPolicyState(handle: WindowHandle): void {
  const state = policyByWindow.get(handle);
  if (!state) return;
  if (state.docClickTimer) clearTimeout(state.docClickTimer);
  policyByWindow.delete(handle);
}
