// "Browse remote library" — opens a separate cb-window with a tree view
// of a peer's shared folders. Click a folder to navigate; click a file
// to queue a download.
//
// Real pc-ui port: built declaratively with the pc-ui widget catalog
// (Box / Table / Empty) inside an .pcui-app-body container,
// same pattern as Surf / Filer. The Table IDL data setter + the
// breadcrumb rebuild stay imperative — high-density, ref-captured.

import { importCss, Box, Table, Empty } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

// Adopted into this browse window's shadow root by mountWindow (manifest
// `styles`), not the global document — the window is isolated. importCss is
// per-URL cached, so these resolve to the same shared sheets index.js adopts.
// The Table widget owns its own styling now (per-window emotion css() for
// declarative `Table()` calls; `tableLegacySheet()` is auto-adopted by
// app-styles for any imperative `createTableElement()` hosts), so no
// cb-table.css adoption is needed here.
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup } from "../../window-actions.js";

import * as net from "./net.js";
import * as peerState from "./peer-state.js";
import * as transfer from "./transfer.js";

// Track open browse windows by pubkey so a second "Browse" click on the
// same peer reuses the existing window.
const openWindows = new Map(); // pubkey → cb-window element

export async function openFor(pubkey) {
  if (!pubkey) return;
  const existing = openWindows.get(pubkey);
  if (existing && document.body.contains(existing)) {
    showWindowGroup(existing);
    return existing;
  }
  const peer = peerState.entryForPubkey(pubkey);
  if (!peer) return;

  // Per-window refs captured by the declarative body.
  /** @type {HTMLElement | null} */
  let crumbHost = null;
  /** @type {any} */
  let tableEl = null;
  /** @type {HTMLElement | null} */
  let emptyEl = null;
  /** @type {(() => void) | null} */
  let disposeRoot = null;

  const win = await mountWindow({
    app: "wire",
    title: "Files of " + (peer.screenName || "anon"),
    width: 480,
    height: 360,
    minWidth: 420,
    minHeight: 300,
    isolated: true,
    styles: [appBodySheet, styleSheet],
    body: () => {
      const container = document.createElement("div");
      container.classList.add("pcui-app-body");
      return container;
    },
    setup: (mountedWin, root) => {
      const container = root.querySelector(".pcui-app-body");
      if (!container) throw new Error("[wire/browse] body container missing after mount");
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      try {
        disposeRoot = render(
          () =>
            Box(
              { className: "swap-browse-root" },
              Box(
                { className: "swap-browse-path" },
                Box({
                  className: "swap-browse-crumb-list",
                  ref: (el) => {
                    crumbHost = el;
                  },
                }),
              ),
              Box(
                { className: "swap-browse-area" },
                Table({
                  className: "swap-browse-list",
                  persist: "wire.browse",
                  ref: (el) => {
                    tableEl = el;
                  },
                }),
                Empty({
                  className: "swap-browse-empty",
                  overlay: true,
                  ref: (el) => {
                    emptyEl = el;
                    el.textContent = "Loading…";
                  },
                }),
              ),
            ),
          /** @type {any} */ (container),
        );
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
      /** @type {any} */ (mountedWin)._wireBrowseDispose = disposeRoot;
    },
  });

  openWindows.set(pubkey, win);
  // Cleanup map entry + dispose Solid root when the window is closed.
  const observer = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      openWindows.delete(pubkey);
      try {
        disposeRoot?.();
      } catch {}
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const state = { pubkey, path: "/" };
  // Stash hosts on the window so the navigate closure can find them.
  /** @type {any} */ (win)._wireBrowse = { crumbHost: () => crumbHost, tableEl: () => tableEl, emptyEl: () => emptyEl };
  await navigate(win, state, "/");
  return win;
}

async function navigate(win, state, path) {
  state.path = path;
  renderPath(win, state);
  const bag = /** @type {any} */ (win)._wireBrowse;
  if (!bag) return;
  const table = bag.tableEl();
  const empty = bag.emptyEl();
  if (!table || !empty) return;
  if (!table.columns?.length) {
    table.columns = [
      {
        id: "name",
        header: "Name",
        accessor: (r) => r.name,
        sortable: true,
        width: 260,
        cell: (r) => {
          const wrap = document.createElement("span");
          if (r.kind === "folder") {
            const ico = document.createElement("span");
            ico.className = "px-icon px-folder";
            ico.style.marginRight = "6px";
            wrap.appendChild(ico);
          }
          wrap.appendChild(document.createTextNode(r.name));
          return wrap;
        },
      },
      {
        id: "size",
        header: "Size",
        sortable: true,
        width: 90,
        align: "right",
        accessor: (r) => (r.kind === "folder" ? -1 : r.size || 0),
        cell: (r) => (r.kind === "folder" ? "" : fmtBytes(r.size || 0)),
      },
      {
        id: "type",
        header: "Type",
        sortable: true,
        width: 90,
        accessor: (r) => (r.kind === "folder" ? "Folder" : r.ext || "file"),
      },
    ];
    table.addEventListener("row-click", (e) => {
      const r = e.detail.row;
      if (r.kind === "folder") {
        const next =
          state.path === "/"
            ? r.name
            : state.path.endsWith("/")
              ? state.path + r.name
              : state.path + "/" + r.name;
        navigate(win, state, next);
      } else {
        const peer = peerState.entryForPubkey(state.pubkey);
        const fullPath =
          state.path === "/" ? r.name : (state.path + "/" + r.name).replace(/\/+/g, "/");
        transfer.download({
          peerPubkey: state.pubkey,
          peerScreenName: peer?.screenName || "anon",
          path: fullPath,
          name: r.name,
          size: r.size || 0,
          hash: r.hash || null,
        });
      }
    });
  }
  table.data = [];
  empty.textContent = "Loading…";

  const peerId = peerState.peerIdFor(state.pubkey);
  if (!peerId) {
    empty.textContent = "Peer is offline.";
    return;
  }

  const resp = await net.lsReq(peerId, path);
  if (!resp.ok) {
    empty.textContent = "Error: " + (resp.error || "unknown");
    return;
  }
  const entries = resp.entries || [];
  empty.textContent = entries.length === 0 ? "Empty folder." : "";
  table.data = entries;
}

function renderPath(win, state) {
  const bag = /** @type {any} */ (win)._wireBrowse;
  if (!bag) return;
  const wrap = bag.crumbHost();
  if (!wrap) return;
  wrap.innerHTML = "";
  const segs = state.path === "/" ? [] : state.path.split("/").filter(Boolean);
  const root = document.createElement("span");
  root.className = "crumb";
  root.textContent = "⌂";
  root.addEventListener("click", () => navigate(win, state, "/"));
  wrap.appendChild(root);
  let acc = "";
  for (const s of segs) {
    acc = acc.endsWith("/") ? acc + s : acc + "/" + s;
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "/";
    wrap.appendChild(sep);
    const c = document.createElement("span");
    c.className = "crumb";
    c.textContent = s;
    const here = acc;
    c.addEventListener("click", () => navigate(win, state, here));
    wrap.appendChild(c);
  }
}

function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return v.toFixed(v >= 10 ? 0 : 1) + " " + u[i];
}
