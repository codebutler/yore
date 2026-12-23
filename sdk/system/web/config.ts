// The in-world web is ONE auto-created site per machine, at a fixed path.
// No per-site name and no docroot config — a peer's pubkey is the address
// (Surf's `yore://<pubkey>/…` scheme). A future "ports" concept could allow
// multiple sites; for now there is exactly one.
//
// The one knob is a master on/off (servingEnabled, default on) — parity with
// file-sharing's toggle. When off we don't announce and the host refuses
// requests (EDISABLED), so peers see a real "not sharing" error.
//
// The machine identity peers see (hostname for display, pubkey for address)
// is shared with file-sharing via sdk/system/neighbors/identity.js. The sandboxed
// page-script Store lives in the yore-netweb `kv` store (see storage.js).

import { systemPreference } from "../../platform/system-preferences.ts";
import { property as busProperty } from "../bus.ts";
import { getIdentity } from "../neighbors/identity.ts";
import { readLocalStorage, writeLocalStorage } from "../../platform/storage.ts";
import { appDataFolder, folder } from "../files.ts";

// Both folders are asked of the bound filesystem at call time (it binds after
// this module loads).

/** Authoring source — what Spin reads + writes. The user's working copy. */
export function siteRoot(): string {
  return folder("site");
}

/**
 * Deployed copy — what net-web actually serves to peers, in web's data
 * folder. Spin's Publish action mirrors siteRoot() → publicRoot() (full
 * sync: any file in Public not in Site is removed). Both dirs are seeded at
 * site-creation time with the same starter index.md, so "never published"
 * doesn't need a special case — the first publish has already happened by
 * the time peers can ask.
 */
export function publicRoot(): string {
  return `${appDataFolder("web")}/Public`;
}

/** Whether a path is in the user's own site: what Spin edits, or its published
 *  copy. Its folder itself is with a slash behind it. */
export function isOfOwnSite(path: string): boolean {
  return [siteRoot(), publicRoot()].some((root) => path.startsWith(`${root}/`));
}

// Master switch, persisted in localStorage so it's a synchronous read (the
// lobby presence builder, the host, and Task Manager all need it sync).
const SERVING_KEY = systemPreference("yore.netweb.serving");
export const TOPIC_SERVING_ENABLED = "yore.netweb.enabled";

function readServing() {
  try {
    return readLocalStorage(SERVING_KEY) !== "0";
  } catch {
    return true;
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
  servingEnabledProp.set(on);
  return on;
}

// Machine identity for presence + self-detection. Thin pass-through to
// net-fs: hostname (the computer name, shown as the server label) + pubkey
// (the stable address).
export async function getWebIdentity() {
  const id = await getIdentity();
  return { hostname: id.hostname, pubkey: id.pubkey };
}
