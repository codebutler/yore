// uplink-consent.ts — the one-time consent prompt offering the Wisp internet
// uplink to the Linux guest, so in-guest `nix` can install packages from a real
// HTTP binary cache (nix-wasm.cachix.org) over the guest's own TCP/IP.
//
// The uplink routes the guest's off-LAN traffic through a THIRD-PARTY Wisp
// gateway, so it stays opt-in — pc's TCP/IP control panel owns the persistent
// setting (`js/vnet/wan/config.ts`). This prompt is just the discoverable
// on-ramp the first time the Linux guest boots without it: it explains the
// relay, lets the user pick one, and (on consent) flips the same saved pref the
// panel writes. It never brings the stack up itself — the caller (kernel-service)
// owns vnet and re-resolves the uplink from the saved pref.
//
// Shown at most once per browser profile: the decision is remembered (a declined
// prompt sets a flag so it never nags; a consented one leaves the pref enabled,
// which the guard also treats as "already decided"). The panel can still
// enable/disable/change the relay afterwards.
import { customDialog } from "../dialog.ts";
import { createSelect } from "../components/cb-select.ts";
import { loadWanPrefs, saveWanPrefs } from "../vnet/wan/config.ts";
import { WAN_PROVIDERS, DEFAULT_PROVIDER_ID } from "../vnet/wan/providers.ts";

const OFFERED_KEY = "cb.linux.uplinkOffered";

/** Already enabled, or already offered-and-declined → don't prompt again. */
function alreadyDecided(): boolean {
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
    /* storage blocked — the in-memory boot won't re-prompt anyway */
  }
}

/**
 * Offer the internet uplink the first time the Linux guest boots without it.
 * On consent, saves the uplink pref (enabled + chosen provider) and returns
 * true; otherwise returns false. Shows at most once per profile.
 */
export async function offerUplinkForNix(): Promise<boolean> {
  if (alreadyDecided()) return false;
  markOffered(); // one-time regardless of the answer

  const prefs = loadWanPrefs();
  const select = createSelect({
    options: WAN_PROVIDERS.map((p) => ({ value: p.id, label: p.label })),
    value: prefs.provider || DEFAULT_PROVIDER_ID,
  });

  const body = document.createElement("div");
  const intro = document.createElement("p");
  intro.style.margin = "0 0 10px";
  intro.textContent =
    "Linux installs software from the internet (the Nix package cache). " +
    "To reach it, route the guest's network through a relay:";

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
    title: "Connect Linux to the Internet",
    body,
    okLabel: "Connect",
    cancelLabel: "Not now",
  });
  if (!ok) return false;

  const provider = select.value || DEFAULT_PROVIDER_ID;
  saveWanPrefs({ ...prefs, enabled: true, provider });
  return true;
}
