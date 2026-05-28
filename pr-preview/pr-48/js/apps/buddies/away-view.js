// "Edit Away Message" dialog. Opens when the user picks "Away" from the
// Buddy List status dropdown, or when they explicitly invoke it from the
// dropdown after already being away. Persists the latest away message
// to prefs and sets status to away.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { current as currentIdentity, setPref } from "../../identity.js";
import { setStatus } from "../../buddies/presence.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
// Shadow content root (body queries go through it).
let root = null;
let textarea = null;
let mountPromise = null;

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}
async function buildWindow() {
  win = await mountWindow({
    app: "buddies",
    title: "Edit Away Message",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-away"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  textarea = root.querySelector(".cb-talk-away-message");
  root.querySelector(".cb-talk-away-cancel").addEventListener("click", () => hideWindowGroup(win));
  root.querySelector(".cb-talk-away-go").addEventListener("click", confirmAway);
  textarea.addEventListener(
    "keydown",
    /** @param {KeyboardEvent} e */ (e) => {
      if (e.key === "Escape") hideWindowGroup(win);
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        confirmAway();
      }
    },
  );
  return win;
}

async function confirmAway() {
  const msg = textarea.value.trim() || "I am away from my computer right now.";
  await setPref("awayMessage", msg);
  await setStatus("away", msg);
  hideWindowGroup(win);
}

export async function open() {
  await mount();
  const id = currentIdentity();
  textarea.value = id?.prefs?.awayMessage || "";
  showWindowGroup(win);
  setTimeout(() => {
    textarea.focus();
    textarea.select();
  }, 80);
}
