// consent.ts — the on-demand "Connect to the Internet?" prompt. The uplink is
// on by default (sdk/system/vnet/wan/config.ts), so this only appears after the
// user turned it off in Settings ▸ Network. The vnet DNS handler
// (sdk/system/vnet.ts) fires it the FIRST time any guest then resolves an
// off-LAN name — i.e. a real internet-access attempt, never local LAN traffic. It lives in the network stack (not any one
// app), so it covers every guest — Linux, v86, QEMU — uniformly.
//
// On Connect it flips the same saved uplink pref the TCP/IP control panel writes
// (sdk/system/vnet/wan/config.ts); index.ts then brings wan0 up. It never touches the
// stack itself.
//
// UI-only (dialog + provider select) and dynamically imported by index.ts, so
// that headless-importable module never drags the dialog renderer in at load.
// Shown at most once per profile: the decision is remembered (decline sets a
// flag; consent leaves the pref enabled, which the guard also treats as decided).
// The panel can still enable/disable/change the relay afterwards.
import { permissionDialog } from "../../../dialog/internal/open-dialog.ts";
import { Box, Select, signal, Text } from "../../../../gui/toolkit.ts";
import { loadWanPrefs, saveWanPrefs, UPLINK_OFFERED_KEY } from "../../wan/config.ts";
import { WAN_PROVIDERS, DEFAULT_PROVIDER_ID } from "./providers.ts";
import { readLocalStorage, writeLocalStorage } from "../../../../platform/storage.ts";

/** Already enabled, or already offered-and-declined → don't prompt again. */
export function uplinkConsentDecided(): boolean {
  try {
    if (loadWanPrefs().enabled) return true;
    return readLocalStorage(UPLINK_OFFERED_KEY) === "1";
  } catch {
    return true; // storage blocked → fail closed (never nag)
  }
}

function markOffered(): void {
  try {
    writeLocalStorage(UPLINK_OFFERED_KEY, "1");
  } catch {
    /* storage blocked — the session guard in index.ts still prevents re-prompts */
  }
}

/**
 * Prompt to route off-LAN traffic through a relay. `name` is the lookup that
 * triggered it (shown for context). On Connect, saves the uplink pref (enabled +
 * chosen provider) and returns true; otherwise returns false. Shows at most once.
 */
export async function promptUplinkConsent(name?: string): Promise<boolean> {
  if (uplinkConsentDecided()) return false;
  markOffered(); // one-time regardless of the answer

  const prefs = loadWanPrefs();
  const provider = signal(prefs.provider || DEFAULT_PROVIDER_ID);
  const select = new Select(WAN_PROVIDERS.map((p) => ({ value: p.id, label: p.label })))
    .bindValue(provider)
    .onChange((value) => {
      provider.set(value);
    });

  const intro = new Text(
    name
      ? `Something on your computer is trying to reach the internet (${name}). Route off-LAN traffic through a relay?`
      : "Something on your computer is trying to reach the internet. Route off-LAN traffic through a relay?",
  ).mB(10);

  const row = new Box()
    .flexRow()
    .gap(8)
    .mB(10)
    .children([new Text("Relay").style("inline"), select]);

  const note = new Text(
    "Off-LAN traffic is tunnelled through this third-party gateway. You can " +
      "change the relay or turn this off any time in Network settings.",
  )
    .m(0)
    .opacity(0.7);

  const body = new Box().children([intro, row, note]);

  // Screen modal by design: a system-level consent prompt that any app's first
  // outbound request can trigger, so no single window owns it.
  const ok = await permissionDialog({
    title: "Connect to the Internet",
    body,
    okLabel: "Connect",
    cancelLabel: "Not now",
  }).result();
  if (!ok) return false;

  saveWanPrefs({ ...prefs, enabled: true, provider: provider.get() || DEFAULT_PROVIDER_ID });
  return true;
}
