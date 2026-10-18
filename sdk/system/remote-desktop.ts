/** Remote Desktop hosting policy. Sessions require local approval. */
import { desktopCapture } from "../platform/desktop-capture.ts";
import { screensaverActive } from "./screensaver/internal/active.ts";
import { networkState } from "./yorenet.ts";
import {
  onRemoteDesktopClientActivity,
  remoteDesktopClientActive,
} from "./remote-desktop/internal/client-activity.ts";

export type RemoteDesktopAvailability =
  | "ready"
  | "offline"
  | "screensaver"
  | "viewing-remote"
  | "capture-unavailable";

export function remoteDesktopAvailability(): RemoteDesktopAvailability {
  if (networkState.get() !== "online") return "offline";
  if (screensaverActive.get()) return "screensaver";
  if (remoteDesktopClientActive()) return "viewing-remote";
  if (!desktopCapture()?.available()) return "capture-unavailable";
  return "ready";
}

export function remoteDesktopAvailable(): boolean {
  return remoteDesktopAvailability() === "ready";
}

export function onRemoteDesktopAvailabilityChanged(listener: () => void): () => void {
  const offCapture = desktopCapture()?.onChanged(listener) ?? (() => {});
  const offSaver = screensaverActive.on(listener);
  const offClient = onRemoteDesktopClientActivity(listener);
  const offNetwork = networkState.on(listener);
  return () => {
    offCapture();
    offSaver();
    offClient();
    offNetwork();
  };
}

export {
  enabled as remoteDesktopEnabled,
  setEnabled as setRemoteDesktopEnabled,
} from "./remote-desktop/internal/config.ts";
