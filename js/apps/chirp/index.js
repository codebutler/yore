// js/apps/chirp/index.js
// Chirp — P2P microblog. Factory app: one singleton window with three
// tabs (Firehose, Following, Profile). Wires tab routing, composer,
// live Firehose feed from net events, and cache hydration on open.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { start as netStart, stop as netStop, post as netPost } from "../../chirp/net.js";
import { getSeen } from "../../chirp/store.js";
import { now } from "../../time.js";
import { networkState } from "../../network/index.js";

const APP_ID = "chirp";

export function create() {
  let win = null;
  let root = null;

  const known = new Set(); // event ids already in the DOM (dedupe)

  let rosterRef = [];
  function getRosterRef() {
    return rosterRef;
  }

  function shortPubkey(pk) {
    return pk ? pk.slice(0, 8) : "????????";
  }

  function relTime(ts) {
    const secs = Math.max(0, Math.round((now().getTime() - ts) / 1000));
    if (secs < 60) return `${secs}s`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m`;
    if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
    return `${Math.floor(secs / 86400)}d`;
  }

  function renderPost(event, rosterName) {
    const el = document.createElement("div");
    el.className = "chirp-post";
    el.dataset.id = event.id;
    el.dataset.author = event.author;
    const name = rosterName || shortPubkey(event.author);
    const head = document.createElement("div");
    head.className = "chirp-post-head";
    const nameEl = document.createElement("span");
    nameEl.className = "chirp-post-name";
    nameEl.textContent = name;
    const handle = document.createElement("span");
    handle.className = "chirp-post-handle";
    handle.textContent = "@" + shortPubkey(event.author);
    const time = document.createElement("span");
    time.className = "chirp-post-time";
    time.textContent = relTime(event.ts);
    head.append(nameEl, handle, time);
    const text = document.createElement("div");
    text.className = "chirp-post-text";
    text.textContent = event.text || "";
    el.append(head, text);
    return el;
  }

  function nameForAuthor(pubkey) {
    const r = getRosterRef().find((x) => x.pubkey === pubkey);
    return r ? r.screenName : "";
  }

  function prependToFeed(feedName, event) {
    if (!root) return;
    const feed = root.querySelector(`.chirp-feed[data-feed="${feedName}"]`);
    if (!feed) return;
    feed.prepend(renderPost(event, nameForAuthor(event.author)));
  }

  function onEvent(event) {
    if (event.kind !== "post") return; // Phase 1: posts only
    if (known.has(event.id)) return;
    known.add(event.id);
    prependToFeed("firehose", event);
    updateStatus();
  }

  function updateStatus() {
    if (!root) return;
    const status = root.querySelector(".chirp-status");
    if (status) status.textContent = networkState.get();
  }

  function wireComposer(r) {
    const ta = r.querySelector(".chirp-compose-text");
    const btn = r.querySelector(".chirp-post-btn");
    const count = r.querySelector(".chirp-charcount");
    ta.addEventListener("input", () => {
      const left = 280 - ta.value.length;
      count.textContent = String(left);
      btn.disabled = ta.value.trim().length === 0;
    });
    btn.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text) return;
      btn.disabled = true;
      try {
        await netPost(text);
        ta.value = "";
        count.textContent = "280";
      } catch (e) {
        console.error("[Chirp] post failed", e);
        btn.disabled = ta.value.trim().length === 0;
      }
    });
  }

  let netStarted = false;
  async function startNetwork() {
    // hydrate from cache first so the feed isn't empty pre-connect
    const cached = await getSeen({ limit: 200 });
    for (const ev of cached.slice().reverse()) onEvent(ev);
    if (netStarted) return;
    netStarted = true;
    await netStart({
      onEvent,
      onRoster: (r) => {
        rosterRef = r;
      },
    });
    updateStatus();
  }

  async function ensureWindow() {
    if (win) return win;
    const tpl = await loadTemplate("js/apps/chirp/template.html", "tpl-chirp");
    win = await mountWindow({
      app: APP_ID,
      title: "Chirp",
      singleton: true,
      width: 460,
      height: 600,
      styles: [styleSheet],
      setup(w, contentRoot) {
        root = contentRoot;
        root.appendChild(tpl);
        wireTabs(root);
        wireComposer(root);
      },
    });
    return win;
  }

  function wireTabs(r) {
    const tabs = r.querySelector(".chirp-tabs");
    tabs.addEventListener("tab-change", (e) => {
      const value = e.detail.value;
      for (const v of r.querySelectorAll(".chirp-view")) {
        v.hidden = v.getAttribute("data-view") !== value;
      }
    });
  }

  return {
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
      await startNetwork();
    },
    hide() {
      const w = getSingletonWindow(APP_ID);
      if (w) hideWindowGroup(w);
    },
    isVisible() {
      const w = getSingletonWindow(APP_ID);
      return !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    },
    onQuit() {
      netStop();
      netStarted = false;
      known.clear();
      win = null;
      root = null;
    },
  };
}
