// Get Info popup: shows a buddy's identicon, status, profile, and current
// warning level.
//
// Real pc-ui port: per-call fresh window, declarative tree of
// intent-shaped widgets (Box for grouping, Label for static text,
// Img for the identicon avatar). State (the resolved record + warn
// level) lives in the open() closure; the identicon SVG and warn
// level are resolved asynchronously and set on the refs captured via
// Img + Label ref callbacks.

import { Box, Label, Img } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup } from "../../window-actions.js";
import { identiconSvg } from "./identicon.js";
import { findPeerByPubkey, getRecord } from "../../buddies/presence.js";
import { warnLevel } from "./warnings.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

function GetInfoBody({ pubkey, rec, refsBag }) {
  return Box(
    { className: "cb-talk-getinfo" },
    Box(
      { className: "cb-talk-getinfo-head" },
      // Identicon avatar — Img is the catalog primitive for arbitrary
      // <img> with class/alt/width/height (sister widget to Image,
      // which is the mask-image icon trick). The ref captures it so
      // the async identiconSvg resolution can set src after mount.
      Img({
        className: "cb-talk-getinfo-icon cb-talk-identicon",
        alt: "",
        width: 48,
        height: 48,
        ref: (el) => {
          refsBag.icon = el;
        },
      }),
      Box(
        {},
        Label({
          className: "cb-talk-getinfo-name",
          text: rec?.screenName || "(unknown)",
        }),
        Label({
          className: "cb-talk-getinfo-status",
          text: rec ? rec.status : "offline",
        }),
      ),
    ),
    Box(
      { className: "cb-talk-getinfo-section" },
      Label({ className: "cb-talk-getinfo-label", text: "Profile" }),
      Label({
        className: "cb-talk-getinfo-profile cb-selectable",
        text: rec?.profile || "(no profile)",
      }),
    ),
    Box(
      { className: "cb-talk-getinfo-section" },
      Label({ className: "cb-talk-getinfo-label", text: "Warning Level" }),
      Label({
        className: "cb-talk-getinfo-warn",
        text: "",
        ref: (el) => {
          refsBag.warn = el;
        },
      }),
    ),
    Box(
      { className: "cb-talk-getinfo-section" },
      Label({ className: "cb-talk-getinfo-label", text: "Pubkey" }),
      // Pubkey is monospace text rendered through the catalog's Label
      // (no semantic <code> / <pre> needed — the .cb-talk-getinfo-
      // pubkey class sets font-family + display:block).
      Label({
        className: "cb-talk-getinfo-pubkey cb-selectable",
        text: pubkey,
      }),
    ),
  );
}

export async function open(pubkey) {
  const peerId = findPeerByPubkey(pubkey);
  const rec = peerId ? getRecord(peerId) : null;
  /** @type {{ icon: HTMLImageElement | null, warn: HTMLElement | null }} */
  const refsBag = { icon: null, warn: null };

  const win = await mountWindow({
    app: "buddies",
    title: "Get Info",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => {
      const container = document.createElement("div");
      container.style.display = "contents";
      return container;
    },
    setup: (mountedWin, root) => {
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      try {
        render(() => GetInfoBody({ pubkey, rec, refsBag }), root);
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  // Identicon + warn level resolve asynchronously; set them on the refs
  // captured during the synchronous render above.
  identiconSvg(pubkey, 48).then((svg) => {
    if (refsBag.icon) {
      refsBag.icon.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    }
  });
  warnLevel(pubkey).then((level) => {
    if (refsBag.warn) refsBag.warn.textContent = level + "%";
  });
  showWindowGroup(win);
}
