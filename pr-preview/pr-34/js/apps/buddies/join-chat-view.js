// "Join a Chat" dialog. Type a name and optional password to join/create
// a room.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { slugify } from "./rooms.js";

let win = null;
let onJoin = null;

export function setOnJoin(fn) {
  onJoin = fn;
}

async function mount() {
  if (win) return win;
  win = await mountWindow({
    app: "buddies",
    title: "Join a Chat",
    minimized: true,
    noMaximize: true,
    noResize: true,
    body: () => loadTemplate("js/apps/buddies/template.html", "tpl-talk-join-chat"),
  });
  const nameEl = /** @type {HTMLInputElement} */ (win.querySelector(".cb-talk-join-name"));
  const pwEl = /** @type {HTMLInputElement} */ (win.querySelector(".cb-talk-join-pw"));
  win.querySelector(".cb-talk-join-cancel").addEventListener("click", () => hideWindowGroup(win));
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
  win.querySelector(".cb-talk-join-go").addEventListener("click", go);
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
  setTimeout(() => win.querySelector(".cb-talk-join-name").focus(), 80);
}
