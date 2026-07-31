// consent.ts — the on-demand "Connect to the Internet?" prompt. The vnet DNS
// handler (js/vnet/index.ts) fires this the FIRST time any guest resolves an
// off-LAN name while the Wisp uplink is off — i.e. the first real internet-access
// attempt, never local LAN traffic. It lives in the network stack (not any one
// app), so it covers every guest — Linux, v86, QEMU — uniformly.
//
// On Connect it flips the same saved uplink pref the TCP/IP control panel writes
// (js/vnet/wan/config.ts); index.ts then brings wan0 up. It never touches the
// stack itself.
//
// DOM-only (dialog + provider select) and dynamically imported by index.ts, so
// that headless-importable module never drags the dialog/DOM in at load. Shown at
// most once per profile: the decision is remembered (decline sets a flag; consent
// leaves the pref enabled, which the guard also treats as decided). The panel can
// still enable/disable/change the relay afterwards.
import { customDialog } from "../../dialog.ts";
import { createSelect } from "../../components/yore-select.ts";
import { loadWanPrefs, saveWanPrefs } from "./config.ts";
import { WAN_PROVIDERS, DEFAULT_PROVIDER_ID } from "./providers.ts";

const OFFERED_KEY = "yore.vnet.uplinkOffered";

/** Already enabled, or already offered-and-declined → don't prompt again. */
export function uplinkConsentDecided(): boolean {
  try {
    if (loadWanPrefs().enabled) return true;
    return localStorage.getItem(OFFERED_KEY) === "1";
  } catch {
    return true; // storage blocked → fail closed (never nag)
  }
}

function markOffered(): void {
  try {
    localStorage.setItem(OFFERED_KEY, "1");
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
  const select = createSelect({
    options: WAN_PROVIDERS.map((p) => ({ value: p.id, label: p.label })),
    value: prefs.provider || DEFAULT_PROVIDER_ID,
  });

  const body = document.createElement("div");
  const intro = document.createElement("p");
  intro.style.margin = "0 0 10px";
  intro.textContent = name
    ? `Something on your computer is trying to reach the internet (${name}). Route off-LAN traffic through a relay?`
    : "Something on your computer is trying to reach the internet. Route off-LAN traffic through a relay?";

  const row = document.createElement("label");
  row.style.cssText = "display:flex; align-items:center; gap:8px; margin:0 0 10px;";
  const cap = document.createElement("span");
  cap.textContent = "Relay";
  row.append(cap, select);

  const note = document.createElement("p");
  note.style.cssText = "margin:0; opacity:0.7;";
  note.textContent =
    "Off-LAN traffic is tunnelled through this third-party gateway. You can " +
    "change the relay or turn this off any time in Network settings.";

  body.append(intro, row, note);

  const ok = await customDialog({
    title: "Connect to the Internet",
    body,
    okLabel: "Connect",
    cancelLabel: "Not now",
  });
  if (!ok) return false;

  saveWanPrefs({ ...prefs, enabled: true, provider: select.value || DEFAULT_PROVIDER_ID });
  return true;
}
