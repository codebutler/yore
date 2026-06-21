// Preferences dialog. Screen name, profile, away message, sounds on/off,
// read receipts on/off.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { current as currentIdentity, setScreenName, setProfile, setPref } from "../../identity.js";
import { broadcastPresence } from "../../pager/presence.js";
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
    app: "pager",
    title: "Pager Preferences",
    minimized: true,
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/pager/template.html", "tpl-pager-prefs"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  root
    .querySelector(".cb-pager-prefs-cancel")
    .addEventListener("click", () => hideWindowGroup(win));
  root.querySelector(".cb-pager-prefs-save").addEventListener("click", save);
  return win;
}

function refresh() {
  const id = currentIdentity();
  root.querySelector(".cb-pager-prefs-name").value = id.screenName;
  root.querySelector(".cb-pager-prefs-profile").value = id.profile || "";
  root.querySelector(".cb-pager-prefs-sounds").checked = id.prefs.soundsEnabled !== false;
  root.querySelector(".cb-pager-prefs-receipts").checked = id.prefs.sendReadReceipts !== false;
  root.querySelector(".cb-pager-prefs-activity").checked = id.prefs.shareActivity !== false;
}

async function save() {
  const name = root.querySelector(".cb-pager-prefs-name").value.trim();
  const profile = root.querySelector(".cb-pager-prefs-profile").value;
  const sounds = root.querySelector(".cb-pager-prefs-sounds").checked;
  const receipts = root.querySelector(".cb-pager-prefs-receipts").checked;
  const activity = root.querySelector(".cb-pager-prefs-activity").checked;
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
