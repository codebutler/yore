import { property } from "../../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

const KEY = "yore.remoteDesktop.serving";
export const enabled = property("yore.remoteDesktop.enabled", readLocalStorage(KEY) === "1");

export function setEnabled(on: boolean): void {
  writeLocalStorage(KEY, on ? "1" : "0");
  enabled.set(on);
}
