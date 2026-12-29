import { systemPreference } from "../../../platform/system-preferences.ts";
import { property } from "../../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { remoteDesktopInputActive } from "../../../platform/desktop-remote-input.ts";
import { peerPolicy } from "../../yorenet/internal/peer-policy.ts";
import { remoteDesktopWorkerTransport } from "./transport.ts";

const KEY = systemPreference("yore.remoteDesktop.serving");
const CLIPBOARD_KEY = "yore.remoteDesktop.clipboard";
const MAX_VIEWERS_KEY = "yore.remoteDesktop.maxViewers";
const ALLOW_RESIZE_KEY = "yore.remoteDesktop.allowResize";
const AUDIO_KEY = "yore.remoteDesktop.audio";
const POINTER_LOCK_KEY = "yore.remoteDesktop.pointerLock";

export type ClipboardSyncMode = "off" | "host-to-client" | "client-to-host" | "bidirectional";

export const DEFAULT_MAX_VIEWERS = 4;
export const MAX_VIEWERS_LIMIT = 8;

/** The mode `raw` names; off for anything else. */
export function parseClipboardMode(raw: string | null): ClipboardSyncMode {
  if (raw === "host-to-client" || raw === "client-to-host" || raw === "bidirectional") return raw;
  return "off";
}

function parseMaxViewers(raw: string | null): number {
  if (!raw) return DEFAULT_MAX_VIEWERS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_VIEWERS_LIMIT)
    return DEFAULT_MAX_VIEWERS;
  return parsed;
}

export const enabled = property("yore.remoteDesktop.enabled", readLocalStorage(KEY) === "1");

export function setEnabled(on: boolean): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.setEnabled(on);
  // The host's physical input revokes control before routing. A remote
  // callback cannot persist its own future sharing permission.
  if (remoteDesktopInputActive()) return false;
  writeLocalStorage(KEY, on ? "1" : "0");
  enabled.set(on);
  return true;
}

export const clipboardSync = property<ClipboardSyncMode>(
  "yore.remoteDesktop.clipboardSync",
  parseClipboardMode(readLocalStorage(CLIPBOARD_KEY)),
);

export function setClipboardSync(mode: ClipboardSyncMode): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.setClipboardSync(mode);
  if (remoteDesktopInputActive()) return false;
  const valid = parseClipboardMode(mode);
  if (valid !== mode && mode !== "off") return false;
  writeLocalStorage(CLIPBOARD_KEY, valid);
  clipboardSync.set(valid);
  return true;
}

export const maxViewers = property<number>(
  "yore.remoteDesktop.maxViewers",
  parseMaxViewers(readLocalStorage(MAX_VIEWERS_KEY)),
);

export function setMaxViewers(count: number): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.setMaxViewers(count);
  if (remoteDesktopInputActive()) return false;
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_VIEWERS_LIMIT) return false;
  writeLocalStorage(MAX_VIEWERS_KEY, String(count));
  maxViewers.set(count);
  return true;
}

export const allowResize = property<boolean>(
  "yore.remoteDesktop.allowResize",
  readLocalStorage(ALLOW_RESIZE_KEY) === "1",
);

export function setAllowResize(on: boolean): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.setAllowResize(on);
  if (remoteDesktopInputActive()) return false;
  writeLocalStorage(ALLOW_RESIZE_KEY, on ? "1" : "0");
  allowResize.set(on);
  return true;
}

export const audioEnabled = property<boolean>(
  "yore.remoteDesktop.audioEnabled",
  readLocalStorage(AUDIO_KEY) === "1",
);

export function setAudioEnabled(on: boolean): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.setAudioEnabled(on);
  if (remoteDesktopInputActive()) return false;
  writeLocalStorage(AUDIO_KEY, on ? "1" : "0");
  audioEnabled.set(on);
  return true;
}

export const allowPointerLock = property<boolean>(
  "yore.remoteDesktop.allowPointerLock",
  readLocalStorage(POINTER_LOCK_KEY) !== "0",
);

export function setAllowPointerLock(on: boolean): boolean {
  const remote = remoteDesktopWorkerTransport();
  if (remote) return remote.setAllowPointerLock(on);
  if (remoteDesktopInputActive()) return false;
  writeLocalStorage(POINTER_LOCK_KEY, on ? "1" : "0");
  allowPointerLock.set(on);
  return true;
}

/** Who may view or control this desktop without being asked ("view",
 *  "control"), and who is refused without being asked. */
export const access = peerPolicy("yore.remoteDesktop.access");
