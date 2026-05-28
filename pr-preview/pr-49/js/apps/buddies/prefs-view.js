// Preferences dialog. Screen name, profile, away message, sounds on/off,
// read receipts on/off.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { current as currentIdentity, setScreenName, setProfile, setPref } from "../../identity.js";
import { broadcastPresence } from "../../buddies/presence.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
// Shadow content root for this window (body queries go through it).
let root = null;
let mountPromise = null;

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
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-prefs"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  root.querySelector(".cb-talk-prefs-cancel").addEventListener("click", () => hideWindowGroup(win));
  root.querySelector(".cb-talk-prefs-save").addEventListener("click", save);
  return win;
}

function refresh() {
  const id = currentIdentity();
  root.querySelector(".cb-talk-prefs-name").value = id.screenName;
  root.querySelector(".cb-talk-prefs-profile").value = id.profile || "";
  root.querySelector(".cb-talk-prefs-sounds").checked = id.prefs.soundsEnabled !== false;
  root.querySelector(".cb-talk-prefs-receipts").checked = id.prefs.sendReadReceipts !== false;
  root.querySelector(".cb-talk-prefs-activity").checked = id.prefs.shareActivity !== false;
}

async function save() {
  const name = root.querySelector(".cb-talk-prefs-name").value.trim();
  const profile = root.querySelector(".cb-talk-prefs-profile").value;
  const sounds = root.querySelector(".cb-talk-prefs-sounds").checked;
  const receipts = root.querySelector(".cb-talk-prefs-receipts").checked;
  const activity = root.querySelector(".cb-talk-prefs-activity").checked;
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
