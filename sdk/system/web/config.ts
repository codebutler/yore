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
// is shared with file-sharing via js/net-fs/identity.js. The sandboxed
// page-script Store lives in the yore-netweb `kv` store (see storage.js).

import { property as busProperty } from "../../sdk/system/bus.ts";
import { getIdentity } from "../net-fs/identity.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/platform/storage.ts";

// Authoring source — what Spin reads + writes. The user's working copy.
export const SITE_ROOT = "/Home/Site";

// Deployed copy — what net-web actually serves to peers. Spin's Publish
// action mirrors SITE_ROOT → PUBLIC_ROOT (full sync: any file in Public not
// in Site is removed). Both dirs are seeded at site-creation time with the
// same starter index.md, so "never published" doesn't need a special case —
// the first publish has already happened by the time peers can ask.
export const PUBLIC_ROOT = "/Home/Library/Web/Public";

// Master switch, persisted in localStorage so it's a synchronous read (the
// lobby presence builder, the host, and Task Manager all need it sync).
const SERVING_KEY = "yore.netweb.serving";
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
  servingEnabledProp.set(!!on);
  return !!on;
}

// Machine identity for presence + self-detection. Thin pass-through to
// net-fs: hostname (the computer name, shown as the server label) + pubkey
// (the stable address).
export async function getWebIdentity() {
  const id = await getIdentity();
  return { hostname: id.hostname, pubkey: id.pubkey };
}
