import { property } from "../../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { remoteDesktopInputActive } from "../../../platform/desktop-remote-input.ts";

const KEY = "yore.remoteDesktop.serving";
export const enabled = property("yore.remoteDesktop.enabled", readLocalStorage(KEY) === "1");

export function setEnabled(on: boolean): boolean {
  // The host's physical input revokes control before routing. A remote
  // callback cannot persist its own future sharing permission.
  if (remoteDesktopInputActive()) return false;
  writeLocalStorage(KEY, on ? "1" : "0");
  enabled.set(on);
  return true;
}
