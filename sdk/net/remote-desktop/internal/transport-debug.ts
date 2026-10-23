import { readLocalStorage } from "../../../platform/storage.ts";

/** Runtime-switchable tracing for the private room, without pixels or input values. */
export function remoteDesktopTransportDebug(event: string, detail?: Record<string, unknown>): void {
  if (readLocalStorage("yore.remoteDesktop.transportDebug") !== "1") return;
  console.info("[remote-desktop-transport]", event, detail ?? {});
}

/** Frame-level timings and sizes are opt-in because animated desktops can
 * produce many samples. Never log image or input content. */
export function remoteDesktopFramesDebug(event: string, detail: Record<string, unknown>): void {
  if (readLocalStorage("yore.remoteDesktop.framesDebug") !== "1") return;
  console.info("[remote-desktop-frames]", event, JSON.stringify(detail));
}
