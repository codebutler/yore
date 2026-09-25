// Per-window document policy state. These values belong to the application
// policy layer, not to the renderer-owned window element, so key them by the
// opaque WindowHandle and keep the DOM shape free of app expandos.

import type { WindowHandle } from "../../sdk/platform/window.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { HistoryLabel, HistoryTimeline } from "../../sdk/gui/internal/history-timeline.ts";
import { nativeWindowHandle } from "./semantic-window.ts";

type WindowIdentity = WindowHandle | Window;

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
  documentEdited: boolean;
  applyDocumentDirty: (() => Promise<void>) | null;
}

const policyByWindow = new WeakMap<WindowHandle, WindowPolicyState>();
// History consumers (the History panel) follow the window's history as the
// app swaps it — Burst installs a scratch history while editing a symbol.
const historyListeners = new WeakMap<WindowHandle, Set<() => void>>();

function stateFor(handle: WindowHandle): WindowPolicyState {
  let state = policyByWindow.get(handle);
  if (!state) {
    state = {
      history: null,
      revert: null,
      closePrompt: null,
      documentEdited: false,
      applyDocumentDirty: null,
    };
    policyByWindow.set(handle, state);
  }
  return state;
}

export function setWindowHistory(handle: WindowIdentity, history: WindowHistory | null): void {
  const native = nativeWindowHandle(handle);
  const state = stateFor(native);
  if (state.history === history) return;
  state.history = history;
  for (const listener of Array.from(historyListeners.get(native) ?? [])) listener();
}

/** Hear the window's history being installed, swapped, or removed. */
export function onWindowHistoryChange(handle: WindowIdentity, listener: () => void): () => void {
  const native = nativeWindowHandle(handle);
  let set = historyListeners.get(native);
  if (!set) historyListeners.set(native, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
  };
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
  policyByWindow.delete(handle);
}
