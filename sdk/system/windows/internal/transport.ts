// Optional worker-side transport for sdk/system/windows.ts (#2703).
// When bound inside an app worker, window-group actions forward to main by WindowRef.

import type { Window } from "../../../gui/toolkit.ts";
import type { WindowEffectRect } from "../../../platform/renderer/window-effects.ts";
import type { WindowHistory, WindowRevert } from "./window-policy-state.ts";

export interface WindowsWorkerTransport {
  showWindowGroup(value: Window, opts?: { bringToFront?: boolean }): void;
  hideWindowGroup(value: Window, opts?: { skipDirtyCheck?: boolean }): void;
  destroyWindowGroup(value: Window, opts?: { origin?: WindowEffectRect | null }): void;
  closeWindow(value: Window, opts?: { origin?: WindowEffectRect | null }): Promise<boolean>;
  showSingleWindow(value: Window): void;
  hideSingleWindow(value: Window): void;
  requestAttention(value: Window): void;
  setWindowDirty(value: Window, dirty: boolean): void;
  frontmostAppWindow(app: string): Window | null;
  setWindowHistory(value: Window, history: WindowHistory | null): void;
  setWindowRevert(value: Window, revert: WindowRevert | null): void;
  setOwner?(owned: Window, owner: Window, opts?: { tool?: boolean }): void;
  ownerOf?(value: Window): Window | null;
  bringToFront?(value: Window): void;
}

let transport: WindowsWorkerTransport | null = null;

export function setWindowsWorkerTransport(next: WindowsWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function windowsWorkerTransport(): WindowsWorkerTransport | null {
  return transport;
}
