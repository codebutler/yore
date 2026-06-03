// Get Info popup: shows a buddy's identicon, status, profile, and current
// warning level.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { identiconSvg } from "./identicon.js";
import { findPeerByPubkey, getRecord } from "../../buzz/presence.js";
import { warnLevel } from "./warnings.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

export async function open(pubkey) {
  // Fresh (uncached) window; capture its shadow content root in setup so
  // body queries don't hit the light-DOM chrome. Typed `any` so tsc
  // doesn't flag the setup-assigned value as possibly-null at use sites.
  let root = /** @type {any} */ (null);
  const win = await mountWindow({
    app: "buzz",
    title: "Get Info",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("legacy/apps/buzz/template.html", "tpl-buzz-getinfo"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  const icon = /** @type {HTMLImageElement} */ (root.querySelector(".cb-buzz-getinfo-icon"));
  identiconSvg(pubkey, 48).then((svg) => {
    icon.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  });
  const peerId = findPeerByPubkey(pubkey);
  const rec = peerId ? getRecord(peerId) : null;
  root.querySelector(".cb-buzz-getinfo-name").textContent = rec?.screenName || "(unknown)";
  root.querySelector(".cb-buzz-getinfo-status").textContent = rec ? rec.status : "offline";
  root.querySelector(".cb-buzz-getinfo-profile").textContent = rec?.profile || "(no profile)";
  root.querySelector(".cb-buzz-getinfo-pubkey").textContent = pubkey;
  const level = await warnLevel(pubkey);
  root.querySelector(".cb-buzz-getinfo-warn").textContent = level + "%";
  showWindowGroup(win);
}
