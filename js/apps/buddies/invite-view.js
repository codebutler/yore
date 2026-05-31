// Invite popups. We show one window per pending invite; Accept joins the
// room (with optional password), Decline / Block dismiss.
//
// Real pc-ui port: each invite is a fresh (uncached) window with a
// declarative tree of intent-shaped widgets (Box for grouping, Label
// for text — the bolded "from" / "room" names are Label variants, not
// raw <strong> tags; Button for actions). Per-invite state lives in
// the showInvite() closure (no module-level mutable state aside from
// the single onAccept callback handle, set via setOnAccept by the
// orchestrator).
//
// All chrome styling is inlined at the call sites via the styled-helpers
// (DialogBody for the card, DialogTitle for the title, TalkButton for the
// action row).

import { Box, Label } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { knock } from "../../buddies/sounds.js";
import { DialogBody, DialogTitle, TalkButton } from "./styled-helpers.js";

// Emphasized "from" + "room" labels in the invite sentence. They used
// to be <strong> tags (now Labels) — the Label widget defaults to
// display:block, so force inline + bold to read as a flowing sentence.
const INVITE_EMPH_STYLE = { display: "inline", fontWeight: "bold" };

let onAccept = null;
export function setOnAccept(fn) {
  onAccept = fn;
}

function InviteBody({ fromName, roomLabel, onAccept: onAcc, onDecline, onBlock }) {
  return DialogBody(
    {},
    DialogTitle({ text: "Chat Invitation" }),
    // Solid's universal insert drops leading pre-built element children
    // when mixed with string siblings via variadic args; wrap the
    // sentence in a `() => [...]` array child so Solid reconciles it as
    // a fragment. The "from" + "room" names render as inline Labels via
    // INVITE_EMPH_STYLE.
    Box(
      {
        style: {
          fontFamily: "'Cairo', sans-serif",
          fontSize: 13,
          lineHeight: 1.5,
          color: "rgb(var(--c-fg) / 0.9)",
        },
      },
      () => [
        Label({ style: INVITE_EMPH_STYLE, text: fromName }),
        " has invited you to join ",
        Label({ style: INVITE_EMPH_STYLE, text: roomLabel }),
        ".",
      ],
    ),
    // Action row — inline .cb-actions base utility.
    Box(
      {
        style: {
          display: "flex",
          gap: 6,
          alignItems: "center",
          justifyContent: "flex-end",
          flex: "0 0 auto",
        },
      },
      TalkButton({ onClick: onDecline, label: "Decline" }),
      TalkButton({ onClick: onBlock, label: "Block" }),
      TalkButton({ onClick: onAcc, label: "Accept" }),
    ),
  );
}

export async function showInvite({ fromName, fromPubkey: _fromPubkey, roomSlug, password }) {
  const roomLabel = roomSlug.startsWith("#") ? roomSlug : "#" + roomSlug;
  const win = await mountWindow({
    app: "buddies",
    title: "Chat Invitation",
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
      const dismiss = () => {
        hideWindowGroup(mountedWin);
        mountedWin.remove();
      };
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      try {
        render(
          () =>
            InviteBody({
              fromName,
              roomLabel,
              onAccept: () => {
                dismiss();
                if (onAccept) onAccept({ roomSlug, password });
              },
              onDecline: dismiss,
              // Block lives in buddy list context; we don't have that wiring here yet.
              onBlock: dismiss,
            }),
          root,
        );
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  showWindowGroup(win);
  knock();
}
