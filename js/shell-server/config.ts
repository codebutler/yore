// Shell-server master switch. Default OFF — exposing a shell is more
// sensitive than net-web's default-on site serving. Persisted in
// localStorage for a sync read (Task Manager / bootstrap).

import { property as busProperty } from "../bus.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";

const SERVING_KEY = "yore.shellServer.serving";
export const TOPIC_SERVING_ENABLED = "yore.shellServer.enabled";

function readServing() {
  try {
    return readLocalStorage(SERVING_KEY) === "1";
  } catch {
    return false;
  }
}

export const servingEnabledProp = busProperty(TOPIC_SERVING_ENABLED, readServing());

export function getServingEnabledSync() {
  return servingEnabledProp.get();
}

export function setServingEnabled(on: boolean) {
  try {
    writeLocalStorage(SERVING_KEY, on ? "1" : "0");
  } catch {
    /* private mode */
  }
  servingEnabledProp.set(!!on);
  return !!on;
}

/** Default winsize for headless / telnet sessions before NAWS arrives. */
export const DEFAULT_WINSIZE = { cols: 80, rows: 24 } as const;
