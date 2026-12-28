// apps/aftertalk/engine.ts — DOM-free retained driver for AfterTalk.
// Composes `EngineSurface("aftertalk")`; the registered "aftertalk" engine
// session (`sdk/lib/aftertalk.ts` via `shell/engines.ts`) owns the worker,
// WebGL2 canvas, EtherTalk L2 bridge, P2P, YoreFS mounts, and VFS persistence.

import { Box, EngineSurface, windowColor } from "../../sdk/gui/toolkit.ts";

export interface AfterTalkDriverCallbacks {
  onStatus(text: string): void;
  onReady(): void;
  onError(message: string): void;
  onBusy(): void;
}

export interface AfterTalkDriver {
  boot(): void;
  teardown(): void;
}

export function createAfterTalkDriver(
  host: Box,
  callbacks: AfterTalkDriverCallbacks,
): AfterTalkDriver {
  const surface = new EngineSurface("aftertalk")
    .fill()
    .background(windowColor())
    .onStatus((message) => {
      if (message === "Ready") callbacks.onReady();
      else if (message.startsWith("Error:")) callbacks.onError(message);
      else if (message !== "Idle") callbacks.onStatus(message);
    })
    .onBusy(() => {
      callbacks.onBusy();
    });
  host.child(surface);
  let disposed = false;

  return {
    boot(): void {
      if (disposed) return;
      surface.load({ url: "aftertalk://app" });
    },
    teardown(): void {
      if (disposed) return;
      disposed = true;
      surface.dispose();
    },
  };
}
