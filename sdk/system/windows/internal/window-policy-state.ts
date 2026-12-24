// Per-window document policy state. These values belong to the semantic
// application identity, not to a renderer-owned peer.

import type { Window } from "../../../gui/toolkit.ts";
import type { HistoryLabel, HistoryTimeline } from "../../../gui/internal/history-timeline.ts";
import { windowsWorkerTransport } from "./transport.ts";

export interface WindowHistory {
  canUndo: () => boolean;
  undo: () => void;
  canRedo: () => boolean;
  redo: () => void;
  // ── Labeled history (the History panel) ──
  // A history with `timeline` gets the document window's History panel for
  // free. createHistory() supplies all four; Text adapts its editor's own.
  /** The steps, the applied count, and whether history is usable now. */
  timeline?: () => HistoryTimeline;
  /** Apply exactly `position` steps. */
  jumpTo?: (position: number) => void;
  /** Hear any change to the timeline. Returns the unsubscribe. */
  subscribe?: (listener: () => void) => () => void;
  /** Record one step BEFORE a mutation the shared chrome makes (Restore). */
  record?: (label?: HistoryLabel) => void;
}

/** How a window comes to show its file as it is now. */
export interface WindowRevertOptions {
  /** Another program changed the file, and the user has not asked for it: the
   *  window stays as it is when the user has gone on by the time the file is
   *  read, and when the file holds nothing the window can show. */
  readonly ifUnedited?: boolean;
  /** To be called right before the document changes, and only if it does. False:
   *  the user is in the middle of something, and it stays as it is. */
  readonly replacing?: () => boolean;
}

export interface WindowRevert {
  enabled?: () => boolean;
  flush?: (() => void) | (() => Promise<unknown>);
  /** Shows the file as it is now. */
  apply?: (options?: WindowRevertOptions) => void | Promise<void>;
}

export type WindowClosePrompt = () => Promise<boolean>;
export type WindowCloseActionResult = undefined | "handled" | "continue-default";
export type WindowCloseAction =
  | ((appWindow: Window) => WindowCloseActionResult | Promise<WindowCloseActionResult>)
  | ((appWindow: Window) => void | Promise<void>);

interface WindowPolicyState {
  history: WindowHistory | null;
  revert: WindowRevert | null;
  closePrompt: WindowClosePrompt | null;
  closeAction: WindowCloseAction | null;
  userClosed: boolean;
  documentEdited: boolean;
  applyDocumentDirty: (() => Promise<void>) | null;
}

const policyByWindow = new WeakMap<Window, WindowPolicyState>();
const historyListeners = new WeakMap<Window, Set<() => void>>();
const revertListeners = new WeakMap<Window, Set<() => void>>();

function stateFor(appWindow: Window): WindowPolicyState {
  let state = policyByWindow.get(appWindow);
  if (!state) {
    state = {
      history: null,
      revert: null,
      closePrompt: null,
      closeAction: null,
      userClosed: false,
      documentEdited: false,
      applyDocumentDirty: null,
    };
    policyByWindow.set(appWindow, state);
  }
  return state;
}

export function setWindowHistory(handle: Window, history: WindowHistory | null): void {
  const native = handle;
  const state = stateFor(native);
  if (state.history === history) return;
  state.history = history;
  windowsWorkerTransport()?.setWindowHistory(native, history);
  for (const listener of Array.from(historyListeners.get(native) ?? [])) listener();
}

/** Hear the window's history being installed, swapped, or removed. */
export function onWindowHistoryChange(handle: Window, listener: () => void): () => void {
  const native = handle;
  let set = historyListeners.get(native);
  if (!set) historyListeners.set(native, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function getWindowHistory(appWindow: Window): WindowHistory | null {
  return policyByWindow.get(appWindow)?.history ?? null;
}

export function setWindowRevert(appWindow: Window, revert: WindowRevert | null): void {
  const state = stateFor(appWindow);
  if (state.revert === revert) return;
  state.revert = revert;
  windowsWorkerTransport()?.setWindowRevert(appWindow, revert);
  for (const listener of Array.from(revertListeners.get(appWindow) ?? [])) listener();
}

/** Hear the window's revert policy being installed, swapped, or removed. */
export function onWindowRevertChange(appWindow: Window, listener: () => void): () => void {
  let set = revertListeners.get(appWindow);
  if (!set) revertListeners.set(appWindow, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function getWindowRevert(appWindow: Window): WindowRevert | null {
  return policyByWindow.get(appWindow)?.revert ?? null;
}

export function setWindowClosePrompt(appWindow: Window, prompt: WindowClosePrompt | null): void {
  stateFor(appWindow).closePrompt = prompt;
}

export function getWindowClosePrompt(appWindow: Window): WindowClosePrompt | null {
  return policyByWindow.get(appWindow)?.closePrompt ?? null;
}

export function setWindowCloseAction(appWindow: Window, action: WindowCloseAction | null): void {
  stateFor(appWindow).closeAction = action;
}

export function getWindowCloseAction(appWindow: Window): WindowCloseAction | null {
  return policyByWindow.get(appWindow)?.closeAction ?? null;
}

export function setWindowUserClosed(appWindow: Window, userClosed: boolean): void {
  stateFor(appWindow).userClosed = userClosed;
}

export function isWindowUserClosed(appWindow: Window): boolean {
  return policyByWindow.get(appWindow)?.userClosed ?? false;
}

export function isWindowDocumentEdited(appWindow: Window): boolean {
  return policyByWindow.get(appWindow)?.documentEdited ?? false;
}

export function setWindowDocumentEdited(appWindow: Window, edited: boolean): void {
  stateFor(appWindow).documentEdited = edited;
}

export function setWindowDocumentDirtyApplier(
  appWindow: Window,
  apply: (() => Promise<void>) | null,
): void {
  stateFor(appWindow).applyDocumentDirty = apply;
}

export function applyWindowDocumentDirty(appWindow: Window): Promise<void> | null {
  return policyByWindow.get(appWindow)?.applyDocumentDirty?.() ?? null;
}

export function clearWindowPolicyState(appWindow: Window): void {
  policyByWindow.delete(appWindow);
}
