// Preferences dialog. Screen name, profile, away message, sounds on/off,
// read receipts on/off.
//
// Real pc-ui port: declarative widget tree
// (Container/Span/FieldLabel/Button + TextField/TextArea/Checkbox) for
// the chrome + editable fields. Singleton dialog — kept the existing
// module-level win cache (system window not in the registry — see
// "hand-cache" exception in CLAUDE.md). TextField/TextArea refs are
// captured in the build closure; checkbox state lives in a per-window
// `createMutable` so the widgets stay reactive without per-input refs.

import { createMutable } from "solid-js";
import { Container, Span, FieldLabel, Button, TextField, TextArea, Checkbox } from "pc-ui";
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
  /** @type {any} */
  state: null,
};

function PrefsBody({ state, onCancel, onSave }) {
  return Container(
    { class: "cb-talk-prefs" },
    Container({ class: "cb-talk-prefs-title" }, "Preferences"),
    FieldLabel(
      {},
      Span({}, "Screen Name"),
      TextField({
        className: "cb-talk-input cb-talk-prefs-name",
        autocomplete: "off",
        ref: (el) => {
          refs.name = el;
        },
      }),
    ),
    FieldLabel(
      {},
      Span({}, "Profile"),
      TextArea({
        className: "cb-talk-input cb-talk-prefs-profile",
        rows: 3,
        ref: (el) => {
          refs.profile = el;
        },
      }),
    ),
    // The Checkbox widget bundles its own label via the `label` prop —
    // Solid's universal insert drops a leading-text-then-element children
    // mix under <label>, so we can't compose a bare Checkbox + " text"
    // string as siblings (settings-sharing has the same gotcha noted in
    // its source). Container.cb-talk-checkbox keeps the CSS hook.
    Container(
      { class: "cb-talk-checkbox" },
      Checkbox({
        checked: () => state.sounds,
        onChange: (v) => {
          state.sounds = v;
        },
        label: "Play sounds",
      }),
    ),
    Container(
      { class: "cb-talk-checkbox" },
      Checkbox({
        checked: () => state.receipts,
        onChange: (v) => {
          state.receipts = v;
        },
        label: "Send read receipts",
      }),
    ),
    Container(
      { class: "cb-talk-checkbox" },
      Checkbox({
        checked: () => state.activity,
        onChange: (v) => {
          state.activity = v;
        },
        label: "Share what I'm listening to and playing",
      }),
    ),
    Container(
      { class: "cb-actions cb-talk-prefs-actions" },
      Button(
        { className: "cb-talk-button cb-talk-prefs-cancel", onClick: onCancel },
        "Cancel",
      ),
      Button(
        { className: "cb-talk-button cb-talk-prefs-save", onClick: onSave },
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
  // Per-window reactive state for the checkbox group; the textfields read
  // through their refs (they're imperative-by-value, no reactive driver).
  refs.state = createMutable({
    sounds: true,
    receipts: true,
    activity: true,
  });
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
              state: refs.state,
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
  if (refs.state) {
    refs.state.sounds = id.prefs.soundsEnabled !== false;
    refs.state.receipts = id.prefs.sendReadReceipts !== false;
    refs.state.activity = id.prefs.shareActivity !== false;
  }
}

async function save() {
  const name = refs.name?.value.trim() || "";
  const profile = refs.profile?.value || "";
  const sounds = !!refs.state?.sounds;
  const receipts = !!refs.state?.receipts;
  const activity = !!refs.state?.activity;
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
