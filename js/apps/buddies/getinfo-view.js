// Get Info popup: shows a buddy's identicon, status, profile, and current
// warning level.
//
// Real pc-ui port: per-call fresh window, declarative tree of
// intent-shaped widgets (Box for grouping, Label for static text,
// Img for the identicon avatar). State (the resolved record + warn
// level) lives in the open() closure; the identicon SVG and warn
// level are resolved asynchronously and set on the refs captured via
// Img + Label ref callbacks.

import { Box, Label, Img, styled } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup } from "../../window-actions.js";
import { identiconSvg } from "./identicon.js";
import { findPeerByPubkey, getRecord } from "../../buddies/presence.js";
import { warnLevel } from "./warnings.js";
import { DialogBody } from "./styled-helpers.js";
// Shared per-window stylesheet, adopted into this window's shadow root.

// Get Info section block — repeats 3× in this view (Profile / Warning
// / Pubkey). Cairo body font, dim foreground. The small uppercase
// caption label inside each section is GetInfoCaption.
const GetInfoSection = styled(Box, {
  fontFamily: "'Cairo', sans-serif",
  fontSize: 13,
  color: "rgb(var(--c-fg) / 0.9)",
});

const GetInfoCaption = styled(Label, {
  fontFamily: "'VT323', monospace",
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  color: "rgb(var(--c-fg) / 0.5)",
  marginBottom: 2,
});

function GetInfoBody({ pubkey, rec, refsBag }) {
  return DialogBody(
    {},
    Box(
      { style: { display: "flex", gap: 10, alignItems: "center" } },
      // Identicon avatar — Img is the catalog primitive for arbitrary
      // <img> with class/alt/width/height. The ref captures it so the
      // async identiconSvg resolution can set src after mount. The
      // `imageRendering: pixelated` keeps the identicon crisp.
      Img({
        style: { imageRendering: "pixelated" },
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
          style: {
            fontFamily: "'VT323', monospace",
            fontSize: 16,
            color: "rgb(var(--c-fg) / 0.95)",
          },
          text: rec?.screenName || "(unknown)",
        }),
        Label({
          style: {
            fontFamily: "'VT323', monospace",
            fontSize: 12,
            color: "rgb(var(--c-fg) / 0.55)",
          },
          text: rec ? rec.status : "offline",
        }),
      ),
    ),
    GetInfoSection(
      {},
      GetInfoCaption({ text: "Profile" }),
      Label({
        style: {
          padding: "5px 7px",
          background: "rgb(var(--c-accent) / 0.04)",
          border: "1px solid rgb(var(--c-accent) / 0.2)",
          minHeight: 30,
          userSelect: "text",
          WebkitUserSelect: "text",
          "& *": { userSelect: "text", WebkitUserSelect: "text" },
        },
        text: rec?.profile || "(no profile)",
      }),
    ),
    GetInfoSection(
      {},
      GetInfoCaption({ text: "Warning Level" }),
      Label({
        style: {
          fontFamily: "'Bitcount Single Ink', 'VT323', monospace",
          fontSize: 18,
          color: "rgb(var(--c-fg) / 0.85)",
        },
        text: "",
        ref: (el) => {
          refsBag.warn = el;
        },
      }),
    ),
    GetInfoSection(
      {},
      GetInfoCaption({ text: "Pubkey" }),
      // Pubkey is monospace text rendered through the catalog's Label
      // (no semantic <code> / <pre> needed — the inline style sets
      // font-family + display:block).
      Label({
        style: {
          display: "block",
          padding: "5px 7px",
          background: "rgb(var(--c-accent) / 0.04)",
          border: "1px solid rgb(var(--c-accent) / 0.2)",
          fontFamily: "'Geist Mono', monospace",
          fontSize: 10,
          wordBreak: "break-all",
          color: "rgb(var(--c-fg) / 0.75)",
          userSelect: "text",
          WebkitUserSelect: "text",
        },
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
