import type { WidgetId } from "../../platform/renderer/types.ts";
// Composition-root services for engine surfaces. Owner lookup returns only a
// semantic window, so native canvas identity stays private to the adapter.
import type { Window } from "./widgets/window.ts";
const owners = new Map<WidgetId, () => Window | null>();
export function registerEngineOwner(id: WidgetId, owner: () => Window | null): () => void {
  owners.set(id, owner);
  return () => {
    owners.delete(id);
  };
}
export function engineOwner(id: WidgetId): Window | null {
  return owners.get(id)?.() ?? null;
}

/** An engine could not start because another holds the emscripten slot. */
export interface EngineBusyNotice {
  /** The engine that could not start ("DOOM"). */
  readonly engine: string;
  /** The engine holding the slot ("ClassiCube"). */
  readonly holder: string;
  /** Aborts when the surface goes away (its window closed, its app quit). */
  readonly signal: AbortSignal;
}

let busy: ((notice: EngineBusyNotice) => void) | null = null;

/** Install the desktop's "quit X first" alert (the shell does, once). */
export function provideEngineBusyNotice(show: ((notice: EngineBusyNotice) => void) | null): void {
  busy = show;
}

/** Tells the user an engine could not start, where a desktop can. */
export function noticeEngineBusy(notice: EngineBusyNotice): void {
  busy?.(notice);
}
