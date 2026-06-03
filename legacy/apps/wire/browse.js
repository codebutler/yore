// "Browse remote library" — opens a separate cb-window with a tree view
// of a peer's shared folders. Click a folder to navigate; click a file
// to queue a download.

import { importCss } from "../../css-import.js";
// Adopted into this browse window's shadow root by mountWindow (manifest
// `styles`), not the global document — the window is isolated. importCss is
// per-URL cached, so these resolve to the same shared sheets index.js adopts;
// the browse markup embeds <cb-table>, so the table chrome is adopted too.
const styleSheet = importCss(import.meta.url, "./style.css");
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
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
  const win = await mountWindow({
    app: "wire",
    title: "Files of " + (peer.screenName || "anon"),
    minWidth: 420,
    minHeight: 300,
    isolated: true,
    styles: [styleSheet, tableSheet],
    body: () => loadTemplate("legacy/apps/wire/template.html", "tpl-wire-browse"),
  });
  openWindows.set(pubkey, win);
  // Cleanup map entry when the window is closed.
  const observer = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      openWindows.delete(pubkey);
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const state = { pubkey, path: "/" };
  await navigate(win, state, "/");
  return win;
}

async function navigate(win, state, path) {
  state.path = path;
  renderPath(win, state);
  const root = /** @type {any} */ (win.$root);
  const table = /** @type {any} */ (root.querySelector(".swap-browse-list"));
  const empty = root.querySelector(".swap-browse-empty");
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
  const contentRoot = /** @type {any} */ (win.$root);
  const wrap = contentRoot.querySelector(".swap-browse-crumb-list");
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
