/** Remote Desktop hosting policy. Sessions require local approval. */
import { desktopCapture } from "../platform/desktop-capture.ts";
import { isPageHidden, onVisibilityChange } from "../platform/lifecycle.ts";
import { screensaverActive } from "./screensaver/internal/active.ts";
import { networkState } from "./yorenet.ts";
import {
  onRemoteDesktopClientActivity,
  remoteDesktopClientActive,
} from "./remote-desktop/internal/client-activity.ts";
import { remoteDesktopWorkerTransport } from "./remote-desktop/internal/transport.ts";

export type RemoteDesktopAvailability =
  | "ready"
  | "offline"
  | "hidden"
  | "screensaver"
  | "viewing-remote"
  | "capture-unavailable"
  /** It is another program that has the desktop, which does not answer or is
   *  locked. */
  | "desktop-unavailable";

export function remoteDesktopAvailability(): RemoteDesktopAvailability {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.availability();
  if (networkState.get() !== "online") return "offline";
  if (isPageHidden()) return "hidden";
  if (screensaverActive.get()) return "screensaver";
  if (remoteDesktopClientActive()) return "viewing-remote";
  if (!desktopCapture()?.available()) return "capture-unavailable";
  return "ready";
}

export function remoteDesktopAvailable(): boolean {
  return remoteDesktopAvailability() === "ready";
}

export function onRemoteDesktopAvailabilityChanged(listener: () => void): () => void {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.onAvailabilityChanged(listener);
  const offCapture = desktopCapture()?.onChanged(listener) ?? (() => {});
  const offSaver = screensaverActive.on(listener);
  const offClient = onRemoteDesktopClientActivity(listener);
  const offNetwork = networkState.on(listener);
  const offVisibility = onVisibilityChange(listener);
  return () => {
    offCapture();
    offSaver();
    offClient();
    offNetwork();
    offVisibility();
  };
}

export {
  enabled as remoteDesktopEnabled,
  setEnabled as setRemoteDesktopEnabled,
  clipboardSync as remoteDesktopClipboardSync,
  setClipboardSync as setRemoteDesktopClipboardSync,
  maxViewers as remoteDesktopMaxViewers,
  setMaxViewers as setRemoteDesktopMaxViewers,
  allowResize as remoteDesktopAllowResize,
  setAllowResize as setRemoteDesktopAllowResize,
  audioEnabled as remoteDesktopAudioEnabled,
  setAudioEnabled as setRemoteDesktopAudioEnabled,
  allowPointerLock as remoteDesktopAllowPointerLock,
  setAllowPointerLock as setRemoteDesktopAllowPointerLock,
  type ClipboardSyncMode,
} from "./remote-desktop/internal/config.ts";
import { access } from "./remote-desktop/internal/config.ts";
export type { TrustedPeer, BlockedPeer, PeerPolicyState } from "./yorenet/internal/peer-policy.ts";

/** Who may view ("view") or control ("control") this desktop without being
 *  asked, and who is refused without being asked. */
export const remoteDesktopPeers = access.state;

/** Forgets a requester's trust or block so they are asked again. False while
 *  a remote viewer is driving this desktop. */
export function forgetRemoteDesktopPeer(pubkey: string): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.forgetPeer(pubkey);
  return access.forget(pubkey);
}
