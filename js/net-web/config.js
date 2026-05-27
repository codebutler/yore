// The in-world web is ONE auto-created site per machine, at a fixed path.
// No per-site name and no docroot config — a peer's pubkey is the address
// (Surf's `surf://<pubkey>/…` scheme). A future "ports" concept could allow
// multiple sites; for now there is exactly one.
//
// The machine identity peers see (hostname for display, pubkey for address)
// is shared with file-sharing via js/net-fs/identity.js. The sandboxed
// page-script Store lives in the cb-netweb `kv` store (see storage.js).

import { getIdentity } from "../net-fs/identity.js";

export const SITE_ROOT = "/Home/Site";

// Machine identity for presence + self-detection. Thin pass-through to
// net-fs: hostname (the computer name, shown as the server label) + pubkey
// (the stable address).
export async function getWebIdentity() {
  const id = await getIdentity();
  return { hostname: id.hostname, pubkey: id.pubkey };
}
