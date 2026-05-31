// "Join a Chat" dialog. Type a name and optional password to join/create
// a room.
//
// Real pc-ui port: declarative tree of intent-shaped widgets (Box for
// grouping + captioned field-rows, Label for the title + per-field
// captions, Button for actions, TextField for the editable inputs).
// The two field rows carry .cb-talk-field — the layout class that
// used to come from `.cb-talk-join label` matching the old <label>
// wrappers. Singleton dialog — kept the existing module-level win
// cache (system window not in the registry — see "hand-cache"
// exception in CLAUDE.md). Field refs are captured in the build
// closure; Enter on either field triggers Go Chat via TextField's
// onKeyDown.

import { Box, Label, TextField } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { slugify } from "./rooms.js";
import { DialogBody, DialogTitle, Field, TalkButton, TalkInput } from "./styled-helpers.js";

let win = null;
let mountPromise = null;
let onJoin = null;
const refs = {
  /** @type {HTMLInputElement | null} */
  name: null,
  /** @type {HTMLInputElement | null} */
  pw: null,
};

export function setOnJoin(fn) {
  onJoin = fn;
}

function JoinBody({ onCancel, onGo }) {
  return DialogBody(
    {},
    DialogTitle({ text: "Join a Chat" }),
    Field(
      {},
      Label({ text: "Chat name" }),
      TalkInput({
        placeholder: "#cool-lounge",
        autocomplete: "off",
        onKeyDown: (e) => {
          if (e.key === "Enter") onGo();
        },
        ref: (el) => {
          refs.name = el;
        },
      }),
    ),
    Field(
      {},
      Label({ text: "Password (optional, makes it private)" }),
      TalkInput({
        type: "password",
        autocomplete: "off",
        onKeyDown: (e) => {
          if (e.key === "Enter") onGo();
        },
        ref: (el) => {
          refs.pw = el;
        },
      }),
    ),
    // Action row — flex / gap 6 / justify-end (the .cb-actions base
    // utility) inlined here.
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
      TalkButton({ onClick: onCancel, label: "Cancel" }),
      TalkButton({ onClick: onGo, label: "Go Chat" }),
    ),
  );
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}

async function buildWindow() {
  win = await mountWindow({
    app: "buddies",
    title: "Join a Chat",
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
        render(
          () =>
            JoinBody({
              onCancel: () => hideWindowGroup(mountedWin),
              onGo: doJoin,
            }),
          root,
        );
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
    },
  });
  return win;
}

async function doJoin() {
  if (!refs.name) return;
  const raw = refs.name.value.trim();
  if (!raw) return;
  const slug = slugify(raw);
  const password = refs.pw?.value || null;
  hideWindowGroup(win);
  refs.name.value = "";
  if (refs.pw) refs.pw.value = "";
  if (onJoin) onJoin(slug, password);
}

export async function open() {
  await mount();
  showWindowGroup(win);
  setTimeout(() => refs.name?.focus(), 80);
}
