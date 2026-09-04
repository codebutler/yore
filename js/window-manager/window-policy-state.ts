// Per-window document policy state. These values belong to the application
// policy layer, not to the renderer-owned window element, so key them by the
// opaque WindowHandle and keep the DOM shape free of app expandos.

import type { WindowHandle } from "../../sdk/platform/window.ts";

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
}

const policyByWindow = new WeakMap<WindowHandle, WindowPolicyState>();

function stateFor(handle: WindowHandle): WindowPolicyState {
  let state = policyByWindow.get(handle);
  if (!state) {
    state = { history: null, revert: null, closePrompt: null, docClickTimer: null };
    policyByWindow.set(handle, state);
  }
  return state;
}

export function setWindowHistory(handle: WindowHandle, history: WindowHistory | null): void {
  stateFor(handle).history = history;
}

export function getWindowHistory(handle: WindowHandle): WindowHistory | null {
  return policyByWindow.get(handle)?.history ?? null;
}

export function setWindowRevert(handle: WindowHandle, revert: WindowRevert | null): void {
  stateFor(handle).revert = revert;
}

export function getWindowRevert(handle: WindowHandle): WindowRevert | null {
  return policyByWindow.get(handle)?.revert ?? null;
}

export function setWindowClosePrompt(handle: WindowHandle, prompt: WindowClosePrompt | null): void {
  stateFor(handle).closePrompt = prompt;
}

export function getWindowClosePrompt(handle: WindowHandle): WindowClosePrompt | null {
  return policyByWindow.get(handle)?.closePrompt ?? null;
}

export function getWindowDocumentClickTimer(
  handle: WindowHandle,
): ReturnType<typeof setTimeout> | null {
  return policyByWindow.get(handle)?.docClickTimer ?? null;
}

export function setWindowDocumentClickTimer(
  handle: WindowHandle,
  timer: ReturnType<typeof setTimeout> | null,
): void {
  stateFor(handle).docClickTimer = timer;
}

export function clearWindowPolicyState(handle: WindowHandle): void {
  const state = policyByWindow.get(handle);
  if (!state) return;
  if (state.docClickTimer) clearTimeout(state.docClickTimer);
  policyByWindow.delete(handle);
}
