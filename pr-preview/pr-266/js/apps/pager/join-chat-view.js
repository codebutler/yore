// "Join a Chat" dialog. Type a name and optional password to join/create
// a room.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { slugify } from "./rooms.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
// Shadow content root (body queries go through it).
let root = null;
let onJoin = null;
let mountPromise = null;

export function setOnJoin(fn) {
  onJoin = fn;
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}
async function buildWindow() {
  win = await mountWindow({
    app: "pager",
    title: "Join a Chat",
    minimized: true,
    noMaximize: true,
    noResize: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/pager/template.html", "tpl-pager-join-chat"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  const nameEl = /** @type {HTMLInputElement} */ (root.querySelector(".cb-pager-join-name"));
  const pwEl = /** @type {HTMLInputElement} */ (root.querySelector(".cb-pager-join-pw"));
  root.querySelector(".cb-pager-join-cancel").addEventListener("click", () => hideWindowGroup(win));
  const go = async () => {
    const raw = nameEl.value.trim();
    if (!raw) return;
    const slug = slugify(raw);
    const password = pwEl.value || null;
    hideWindowGroup(win);
    nameEl.value = "";
    pwEl.value = "";
    if (onJoin) onJoin(slug, password);
  };
  root.querySelector(".cb-pager-join-go").addEventListener("click", go);
  nameEl.addEventListener(
    "keydown",
    /** @param {KeyboardEvent} e */ (e) => {
      if (e.key === "Enter") go();
    },
  );
  pwEl.addEventListener(
    "keydown",
    /** @param {KeyboardEvent} e */ (e) => {
      if (e.key === "Enter") go();
    },
  );
  return win;
}

export async function open() {
  await mount();
  showWindowGroup(win);
  setTimeout(() => root.querySelector(".cb-pager-join-name").focus(), 80);
}
