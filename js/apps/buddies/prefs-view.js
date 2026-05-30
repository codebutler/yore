// Preferences dialog. Screen name, profile, away message, sounds on/off,
// read receipts on/off.
//
// Real pc-ui port: declarative h() body for labels + buttons, TextField /
// TextArea / Checkbox widgets for the editable fields. Singleton dialog
// — kept the existing module-level win cache (system window not in the
// registry — see "hand-cache" exception in CLAUDE.md). Field refs are
// captured in the build closure.

import { h, TextField, TextArea, Checkbox } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { current as currentIdentity, setScreenName, setProfile, setPref } from "../../identity.js";
import { broadcastPresence } from "../../buddies/presence.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
let mountPromise = null;
const refs = {
  /** @type {HTMLInputElement | null} */
  name: null,
  /** @type {HTMLTextAreaElement | null} */
  profile: null,
  /** @type {HTMLInputElement | null} */
  sounds: null,
  /** @type {HTMLInputElement | null} */
  receipts: null,
  /** @type {HTMLInputElement | null} */
  activity: null,
};

function PrefsBody({ onCancel, onSave }) {
  return h(
    "div",
    { class: "cb-talk-prefs" },
    h("div", { class: "cb-talk-prefs-title" }, "Preferences"),
    h(
      "label",
      {},
      h("span", {}, "Screen Name"),
      TextField({
        className: "cb-talk-input cb-talk-prefs-name",
        autocomplete: "off",
        ref: (el) => {
          refs.name = el;
        },
      }),
    ),
    h(
      "label",
      {},
      h("span", {}, "Profile"),
      TextArea({
        className: "cb-talk-input cb-talk-prefs-profile",
        rows: 3,
        ref: (el) => {
          refs.profile = el;
        },
      }),
    ),
    h(
      "label",
      { class: "cb-talk-checkbox" },
      h("input", {
        type: "checkbox",
        class: "cb-talk-prefs-sounds",
        ref: (el) => {
          refs.sounds = el;
        },
      }),
      " Play sounds",
    ),
    h(
      "label",
      { class: "cb-talk-checkbox" },
      h("input", {
        type: "checkbox",
        class: "cb-talk-prefs-receipts",
        ref: (el) => {
          refs.receipts = el;
        },
      }),
      " Send read receipts",
    ),
    h(
      "label",
      { class: "cb-talk-checkbox" },
      h("input", {
        type: "checkbox",
        class: "cb-talk-prefs-activity",
        ref: (el) => {
          refs.activity = el;
        },
      }),
      " Share what I'm listening to and playing",
    ),
    h(
      "div",
      { class: "cb-actions cb-talk-prefs-actions" },
      h(
        "button",
        { class: "cb-talk-button cb-talk-prefs-cancel", onClick: onCancel },
        "Cancel",
      ),
      h(
        "button",
        { class: "cb-talk-button cb-talk-prefs-save", onClick: onSave },
        "Save",
      ),
    ),
  );
}

// Concurrent open() calls must share one mount: mountWindow is async, so a
// bare `if (win)` guard races and double-mounts (the bug that hit the network
// modal). Cache the in-flight build promise.
async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}

async function buildWindow() {
  win = await mountWindow({
    app: "buddies",
    title: "Buzz Preferences",
    minimized: true,
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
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
        render(
          () =>
            PrefsBody({
              onCancel: () => hideWindowGroup(mountedWin),
              onSave: save,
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

function refresh() {
  const id = currentIdentity();
  if (refs.name) refs.name.value = id.screenName;
  if (refs.profile) refs.profile.value = id.profile || "";
  if (refs.sounds) refs.sounds.checked = id.prefs.soundsEnabled !== false;
  if (refs.receipts) refs.receipts.checked = id.prefs.sendReadReceipts !== false;
  if (refs.activity) refs.activity.checked = id.prefs.shareActivity !== false;
}

async function save() {
  const name = refs.name?.value.trim() || "";
  const profile = refs.profile?.value || "";
  const sounds = !!refs.sounds?.checked;
  const receipts = !!refs.receipts?.checked;
  const activity = !!refs.activity?.checked;
  if (name) await setScreenName(name);
  await setProfile(profile);
  await setPref("soundsEnabled", sounds);
  await setPref("sendReadReceipts", receipts);
  await setPref("shareActivity", activity);
  hideWindowGroup(win);
  await broadcastPresence();
}

export async function open() {
  await mount();
  refresh();
  showWindowGroup(win);
}
