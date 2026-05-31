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
// per-URL cached, so this resolves to the same shared sheet index.js adopts.
// No app-local style.css — the browse window's chrome lives inline on the
// pc-ui call sites below, same Phase 2 contract as wire/index.js.
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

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
    styles: [appBodySheet],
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
              {
                style: {
                  display: "flex",
                  flexDirection: "column",
                  height: "100%",
                  background: "var(--bg-window)",
                },
              },
              Box(
                {
                  style: {
                    padding: "4px 8px",
                    borderBottom: "1px solid rgb(var(--c-fg) / 0.3)",
                    background: "rgb(var(--c-fg) / 0.06)",
                    color: "rgb(var(--c-fg))",
                  },
                },
                Box({
                  ref: (el) => {
                    crumbHost = el;
                  },
                }),
              ),
              Box(
                {
                  // `position: relative` so the overlay Empty can anchor.
                  style: {
                    position: "relative",
                    flex: "1 1 auto",
                    display: "flex",
                    flexDirection: "column",
                    minHeight: 0,
                  },
                },
                Table({
                  persist: "wire.browse",
                  ref: (el) => {
                    tableEl = el;
                    // Match the old `.swap-browse-area > .swap-browse-list`
                    // rule that filled the available space.
                    Object.assign(el.style, { flex: "1 1 auto", minHeight: 0 });
                  },
                }),
                Empty({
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
            // `px-icon px-folder` are global icon classes (css/icons.css,
            // adopted into every app's shadow root via appBaseSheets) —
            // not a wire-local style hook. The vertical-align/opacity
            // tweak that the old `.swap-browse-list .px-icon` rule added
            // rides here as inline style.
            ico.className = "px-icon px-folder";
            Object.assign(ico.style, {
              marginRight: "6px",
              verticalAlign: "middle",
              opacity: "0.7",
            });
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
  const mkCrumb = (label) => {
    const el = document.createElement("span");
    Object.assign(el.style, {
      cursor: "var(--cursor-pointer)",
      color: "rgb(var(--c-accent))",
    });
    el.textContent = label;
    el.addEventListener("mouseenter", () => {
      el.style.textDecoration = "underline";
    });
    el.addEventListener("mouseleave", () => {
      el.style.textDecoration = "";
    });
    return el;
  };
  const mkSep = () => {
    const el = document.createElement("span");
    Object.assign(el.style, { color: "rgb(var(--c-fg) / 0.4)", margin: "0 4px" });
    el.textContent = "/";
    return el;
  };
  const root = mkCrumb("⌂");
  root.addEventListener("click", () => navigate(win, state, "/"));
  wrap.appendChild(root);
  let acc = "";
  for (const s of segs) {
    acc = acc.endsWith("/") ? acc + s : acc + "/" + s;
    wrap.appendChild(mkSep());
    const c = mkCrumb(s);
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
