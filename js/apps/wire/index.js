// Wire — P2P file sharing app. Search across peers, browse their shared
// folders, transfer files with resume + queue, public lobby chat.
//
// Standard windowed-app surface: show / hide / isVisible / onQuit / openUrl.
// The main window is a SINGLETON — one Wire process per page. Browse
// sub-windows (one per peer) live in browse.js. Network + library +
// transfers persist across hide(); only onQuit() tears them down.
//
// Real pc-ui port: mountWindow with declarative body built from the
// pc-ui widget catalog (Box, Label, VStack, Tabs, TextField, TextArea,
// Select, Empty, Table, Button, Progress) — apps must NOT reach for raw
// renderer hyperscript. Reactive per-window state lives in a Solid
// createMutable inside the create() closure (no module-level mutable
// state). Closure helpers read it; widget props are function-valued so
// they re-evaluate on state changes.
//
// Imperative bits that stayed imperative (high-density rendering paths
// where Solid's per-cell reactivity would be heavier than imperative
// rebuilds):
//   - Search results <table> (rebuilds on every hit batch) — the
//     table skeleton itself is stamped imperatively inside a Box's
//     ref callback, then renderResults() repopulates thead/tbody.
//   - Hot List <div> rows (rebuilds on every peer-state tick)
//   - Lobby scrollback <div> (append-only log)
//   - Lobby members <div> rows
//   - Wishlist <div> rows
//   - cb-table (search-results columns, transfer downloads/uploads,
//     library roots — cb-table's own data setter is imperative).

import { createMutable } from "solid-js";
import {
  importCss,
  VStack,
  Box,
  Label,
  TextField,
  TextArea,
  Tabs,
  Button,
  Progress,
  Empty,
  Select,
  Table,
} from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { tooltip } from "../../tooltip.js";

// pc-ui's body wrapper sheet (defineApp's default). Multi-instance and
// custom mountWindow apps adopt this for the .pcui-app-body reset /
// flex-column behavior — same as Surf / Stickies / Filer.
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated. The browse
// + main windows embed <cb-table>, whose light-DOM markup needs the shared
// table chrome inside the shadow boundary, so cb-table.css is adopted too.
// Kept as promises; resolveAppSheets awaits them.
const styleSheet = importCss(import.meta.url, "./style.css");
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { pickPath } from "../../file-picker.js";
import { alertDialog, confirmDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { add as addTray, remove as removeTray } from "../../taskbar/tray.js";
import { toggleAppVisibility, quitApp, loadAppModule } from "../../app-registry.js";
import { openContextMenu } from "../../context-menu.js";

import * as settings from "./settings.js";
import * as library from "./library.js";
import * as net from "./net.js";
import * as peerState from "./peer-state.js";
import * as transfer from "./transfer.js";
import * as lobby from "./lobby.js";
import * as wishlist from "./wishlist.js";
import * as browse from "./browse.js";
import { current as currentIdentity } from "../../identity.js";

export function create() {
  // ── Per-instance state (lives in this closure for the lifetime of
  // the wire process; no module-level mutable state). ───────────────

  /** @type {any} */
  let win = null;
  // The window's shadow content root — every body query goes through this,
  // not the cb-window element (whose light DOM only holds chrome).
  /** @type {ShadowRoot | null} */
  let contentRoot = null;
  let libraryReady = false;
  let netReady = false;
  /** @type {Promise<void> | null} */
  let bootstrapPromise = null;
  /** @type {(() => void) | null} */
  let unsubLibrary = null;
  /** @type {(() => void) | null} */
  let unsubPeerState = null;
  /** @type {(() => void) | null} */
  let disposeRoot = null;

  // Reactive state — drives the declarative shell (active tab, button
  // enable/disable, counts, scanning flag).
  const state = createMutable({
    activeTab: "search",
    searchKind: "",
    searchQuery: "",
    cancelDisabled: true,
    getDisabled: true,
    resultCount: 0,
    libCount: 0,
    libBytes: "0 B",
    libTagged: 0,
    libTaggedTotal: 0,
    libKinds: "",
    libWhen: "never",
    libScanning: false,
    hotlistCount: 0,
    wishlistCountText: "",
    wishlistOpen: true,
    lobbyText: "",
    wishQuery: "",
    wishKind: "",
  });

  // Imperative refs captured via the declarative body's ref callbacks.
  /** @type {HTMLTableSectionElement | null} */
  let resultsTbody = null;
  /** @type {HTMLTableRowElement | null} */
  let resultsThead = null;
  /** @type {HTMLTableElement | null} */
  let resultsTable = null;
  /** @type {HTMLDivElement | null} */
  let hotlistList = null;
  /** @type {HTMLProgressElement | null} */
  let libProgress = null;
  /** @type {any} */
  let rootsTable = null;
  /** @type {any} */
  let downloadsTable = null;
  /** @type {any} */
  let uploadsTable = null;
  /** @type {HTMLDivElement | null} */
  let lobbyScrollback = null;
  /** @type {HTMLDivElement | null} */
  let lobbyMembersEl = null;
  /** @type {HTMLDivElement | null} */
  let wishlistList = null;

  // Active search state — latest reqId wins, prior hits are discarded.
  const searchState = {
    /** @type {string | null} */
    reqId: null,
    rows: /** @type {any[]} */ ([]),
    byKey: /** @type {Map<string, any>} */ (new Map()),
    selected: /** @type {Set<string>} */ (new Set()),
  };

  const pingedPeers = /** @type {Set<string>} */ (new Set());

  function wireWin() {
    return getSingletonWindow("wire");
  }

  function ensureTrayIcon() {
    addTray({
      id: "wire",
      label: "Wire",
      icon: "px-lime",
      onClick: () => toggleAppVisibility("wire"),
      onContextMenu: (e) =>
        openContextMenu(e.clientX, e.clientY, [{ label: "Quit", action: () => quitApp("wire") }]),
    });
  }

  // ── Standard surface ───────────────────────────────────────────────

  function isVisible() {
    const w = wireWin();
    return !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await mountWindow({
      app: "wire",
      title: "Wire",
      singleton: true,
      width: 760,
      height: 520,
      minWidth: 580,
      minHeight: 380,
      isolated: true,
      styles: [appBodySheet, styleSheet, tableSheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        win = mountedWin;
        contentRoot = root;
        if (!isMobile()) {
          win.style.width = "760px";
          win.style.height = "520px";
        }
        const container = root.querySelector(".pcui-app-body");
        if (!container) throw new Error("[wire] body container missing after mount");
        const prevWin = activeWin.current;
        const prevCss = activeCss.current;
        activeWin.current = /** @type {any} */ (mountedWin);
        activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
        try {
          disposeRoot = render(() => WireBody(), container);
        } finally {
          activeWin.current = prevWin;
          activeCss.current = prevCss;
        }
        // Seed transfers tables; the transfer subscribe arrives lazily
        // when bootstrap runs, but the data setter is idempotent so a
        // first paint with empty data is safe.
        renderTransfers({ downloads: [], uploads: [] });
        renderResults();
        renderHotList();
        renderLibrary();
        renderWishlist();
        renderLobbyMembers();
      },
    });
    ensureTrayIcon();
    showWindowGroup(w);
    if (!libraryReady) bootstrapLibrary();
    if (!netReady) bootstrap();
  }

  function hide() {
    const w = wireWin();
    if (w) hideWindowGroup(w);
  }

  function onQuit() {
    if (unsubLibrary) {
      unsubLibrary();
      unsubLibrary = null;
    }
    if (unsubPeerState) {
      unsubPeerState();
      unsubPeerState = null;
    }
    try {
      wishlist.stop();
    } catch {}
    try {
      transfer.cancelAll();
    } catch {}
    try {
      net.stop();
    } catch {}
    lobby.reset();
    netReady = false;
    bootstrapPromise = null;
    library.reset();
    peerState.reset();
    libraryReady = false;
    try {
      disposeRoot?.();
    } catch {}
    disposeRoot = null;
    const w = wireWin();
    if (w) w.remove();
    win = null;
    contentRoot = null;
    removeTray("wire");
  }

  function bootstrapLibrary() {
    if (libraryReady) return;
    libraryReady = true;
    unsubLibrary = library.subscribe(() => {
      if (contentRoot) renderLibrary();
      if (netReady)
        try {
          net.announceLibrary();
        } catch {}
    });
    library.installWatchers();
    library.scan();
  }

  function bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;
    bootstrapPromise = (async () => {
      try {
        await net.start({
          onXfReq: transfer.handleIncomingRequest,
          onXfChunk: transfer.handleIncomingChunk,
          onXfErr: transfer.handleIncomingError,
          onXfQueued: transfer.handleIncomingQueued,
          onChat: lobby.handleIncoming,
        });
        netReady = true;
        wishlist.start();
        await transfer.restoreFromIdb();
        let lastPeerCount = -1;
        unsubPeerState = peerState.subscribe(() => {
          if (!contentRoot) return;
          renderHotList();
          renderLobbyMembers();
          const n = peerState.all().length;
          if (n > lastPeerCount) {
            lastPeerCount = n;
            if (n > 0) wishlist.onPeerJoin();
          }
        });
        // Subscribe to transfers after bootstrap; the initial render at
        // setup() time was empty.
        transfer.subscribe((snap) => renderTransfers(snap));
        // Subscribe to lobby + wishlist after bootstrap.
        lobby.subscribe(() => renderLobbyScrollback());
        wishlist.subscribe(() => renderWishlist());
      } catch (e) {
        console.warn("[wire] bootstrap failed", e);
        bootstrapPromise = null;
      }
    })();
    return bootstrapPromise;
  }

  // ── Tab switching ──────────────────────────────────────────────────

  function switchTab(name) {
    state.activeTab = name;
  }

  // ── Search ────────────────────────────────────────────────────────

  function runSearch() {
    const q = state.searchQuery.trim();
    if (!q) return;
    if (q.startsWith("wire://")) {
      handleWireUrl(q);
      state.searchQuery = "";
      return;
    }
    if (!netReady) {
      bootstrap().then(runSearch);
      return;
    }
    if (searchState.reqId) net.cancelSearch(searchState.reqId);
    searchState.rows = [];
    searchState.byKey.clear();
    searchState.selected.clear();
    renderResults();
    state.cancelDisabled = false;
    state.getDisabled = true;

    const reqId = net.search(q, state.searchKind || null, (payload, peerId) => {
      if (payload.reqId !== searchState.reqId) return;
      const peer = {
        fromPubkey: payload.fromPubkey,
        screenName: payload.screenName,
        peerId,
      };
      for (const file of payload.files || []) {
        const key = file.hash || `${file.name}|${file.size}`;
        const existing = searchState.byKey.get(key);
        if (existing) {
          existing.peers.set(peer.fromPubkey, peer);
        } else {
          searchState.byKey.set(key, {
            key,
            file,
            peers: new Map([[peer.fromPubkey, peer]]),
          });
        }
      }
      renderResults();
    });
    searchState.reqId = reqId;
  }

  function cancelSearch() {
    if (searchState.reqId) net.cancelSearch(searchState.reqId);
    searchState.reqId = null;
    state.cancelDisabled = true;
  }

  function getSelected() {
    const keys = [...searchState.selected];
    let kicked = 0;
    for (const key of keys) {
      const g = searchState.byKey.get(key);
      if (!g) continue;
      const peers = [...g.peers.values()];
      peers.sort(
        (a, b) =>
          (peerState.get(a.peerId)?.lastPing ?? 99999) -
          (peerState.get(b.peerId)?.lastPing ?? 99999),
      );
      const peer = peers[0];
      if (!peer) continue;
      transfer.download({
        peerPubkey: peer.fromPubkey,
        peerScreenName: peer.screenName,
        path: g.file.path,
        name: g.file.name,
        size: g.file.size,
        hash: g.file.hash || null,
      });
      kicked++;
    }
    if (kicked > 0) switchTab("transfer");
  }

  function renderResults() {
    if (!resultsTbody || !resultsThead || !resultsTable) return;
    const kind = state.searchKind || "";
    while (resultsTbody.firstChild) resultsTbody.removeChild(resultsTbody.firstChild);

    resultsTable.classList.toggle("cols-audio", kind === "audio");
    while (resultsThead.firstChild) resultsThead.removeChild(resultsThead.firstChild);
    if (kind === "audio") {
      appendHeaders(resultsThead, [
        ["Title", "swap-c-title"],
        ["Artist", "swap-c-artist"],
        ["Album", "swap-c-album"],
        ["Time", "swap-c-time"],
        ["Bitrate", "swap-c-bitrate"],
        ["Size", "swap-c-size"],
        ["Sources", "swap-c-src"],
        ["User", "swap-c-user"],
        ["Ping", "swap-c-ping"],
      ]);
    } else {
      appendHeaders(resultsThead, [
        ["File Name", "swap-c-name"],
        ["Size", "swap-c-size"],
        ["Type", "swap-c-type"],
        ["Sources", "swap-c-src"],
        ["User", "swap-c-user"],
        ["Ping", "swap-c-ping"],
      ]);
    }

    const groups = [...searchState.byKey.values()];
    groups.sort((a, b) => a.file.name.localeCompare(b.file.name));

    for (const g of groups) {
      const tr = document.createElement("tr");
      tr.dataset.key = g.key;
      if (g.peers.size > 1) tr.classList.add("grouped");
      if (searchState.selected.has(g.key)) tr.classList.add("is-selected");

      const peers = [...g.peers.values()];
      peers.sort(
        (a, b) =>
          (peerState.get(a.peerId)?.lastPing ?? 99999) -
          (peerState.get(b.peerId)?.lastPing ?? 99999),
      );
      const primary = peers[0];
      const rtt = peerState.get(primary?.peerId)?.lastPing;

      if (kind === "audio") {
        const m = g.file.meta || {};
        tdAppend(tr, m.title || g.file.name.replace(/\.[^.]+$/, ""), "swap-c-title");
        tdAppend(tr, m.artist || "", "swap-c-artist");
        tdAppend(tr, m.album || "", "swap-c-album");
        tdAppend(tr, m.durationSec ? fmtTime(m.durationSec) : "", "swap-c-time");
        tdAppend(tr, m.bitrateKbps ? m.bitrateKbps + "k" : "", "swap-c-bitrate");
        tdAppend(tr, fmtBytes(g.file.size || 0), "swap-c-size");
        tdAppend(tr, String(g.peers.size), "swap-c-src");
        tdAppendUser(tr, primary, g);
        tdAppend(tr, rtt ? Math.round(rtt) + " ms" : "—", "swap-c-ping");
      } else {
        tdAppend(tr, g.file.name, "swap-c-name");
        tdAppend(tr, fmtBytes(g.file.size || 0), "swap-c-size");
        const typeText =
          g.file.kind === "image" && g.file.meta?.width
            ? `${g.file.meta.width}×${g.file.meta.height}`
            : g.file.ext || g.file.kind || "";
        tdAppend(tr, typeText, "swap-c-type");
        tdAppend(tr, String(g.peers.size), "swap-c-src");
        tdAppendUser(tr, primary, g);
        tdAppend(tr, rtt ? Math.round(rtt) + " ms" : "—", "swap-c-ping");
      }

      tr.addEventListener("click", (e) => {
        if (!(e.ctrlKey || e.metaKey || e.shiftKey)) searchState.selected.clear();
        if (searchState.selected.has(g.key)) searchState.selected.delete(g.key);
        else searchState.selected.add(g.key);
        renderResults();
      });
      resultsTbody.appendChild(tr);

      if (primary?.peerId && !pingedPeers.has(primary.peerId)) {
        pingedPeers.add(primary.peerId);
        net.ping(primary.peerId).then(() => renderResults());
      }
    }

    state.resultCount = groups.length;
    state.getDisabled = searchState.selected.size === 0;
  }

  function tdAppendUser(tr, primary, group) {
    const td = document.createElement("td");
    td.className = "swap-c-user";
    td.textContent = primary?.screenName || "?";
    tooltip(td, "Right-click for actions");
    td.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openPeerMenu(e, primary?.fromPubkey, primary?.screenName, group);
    });
    tr.appendChild(td);
  }

  // ── Hot List ───────────────────────────────────────────────────────

  function renderHotList() {
    if (!hotlistList) return;
    const buddies = settings.getHotList();
    while (hotlistList.firstChild) hotlistList.removeChild(hotlistList.firstChild);
    for (const b of buddies) {
      const live = peerState.entryForPubkey(b.pubkey);
      const row = document.createElement("div");
      if (live) row.classList.add("online");
      const dot = document.createElement("span");
      dot.className = "dot";
      tooltip(dot, live ? "Online" : "Offline");
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = live?.screenName || b.screenName || "anon";
      const lib = document.createElement("span");
      lib.className = "libcount";
      lib.textContent = live ? `${live.libCount || 0} files` : "offline";
      const rm = document.createElement("button");
      rm.className = "remove";
      rm.textContent = "×";
      tooltip(rm, "Remove from Hot List");
      rm.addEventListener("click", () => {
        const next = settings.getHotList().filter((x) => x.pubkey !== b.pubkey);
        settings.setHotList(next);
        renderHotList();
      });
      row.appendChild(dot);
      row.appendChild(name);
      row.appendChild(lib);
      row.appendChild(rm);
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openPeerMenu(e, b.pubkey, b.screenName, null);
      });
      row.addEventListener("dblclick", () => browse.openFor(b.pubkey));
      hotlistList.appendChild(row);
    }
    state.hotlistCount = buddies.length;
  }

  // ── Library ────────────────────────────────────────────────────────

  async function addShareRoot() {
    const path = await pickPath({
      title: "Add Folder to Share",
      mode: "directory",
      startPath: "/Home",
      okLabel: "Share",
    });
    if (!path) return;
    if (!path.startsWith("/Home/")) {
      await alertDialog("Shared folders must live under /Home.", { title: "Wire" });
      return;
    }
    const roots = settings.getShareRoots();
    if (roots.includes(path)) return;
    settings.setShareRoots([...roots, path]);
    library.installWatchers();
    library.scan({ roots: [path] });
    renderLibrary();
  }

  function renderLibrary() {
    state.libCount = library.size();
    state.libBytes = fmtBytes(library.totalBytes());
    const cat = library.getCatalog();
    const tagged = cat.filter((r) => r.indexState === "done").length;
    state.libTagged = tagged;
    state.libTaggedTotal = cat.length;
    if (libProgress) {
      libProgress.max = Math.max(1, cat.length);
      libProgress.value = tagged;
    }

    const kinds = library.kindBreakdown();
    const parts = [];
    for (const [k, n] of Object.entries(kinds)) {
      if (n > 0) parts.push(`${k}: ${n}`);
    }
    state.libKinds = parts.length ? parts.join(" · ") : "";

    const ts = library.lastScan();
    state.libWhen = ts ? new Date(ts).toLocaleTimeString() : "never";
    state.libScanning = library.isScanning();

    if (!rootsTable) return;
    const roots = settings.getShareRoots();
    const counts = library.rootCounts();
    if (!rootsTable.columns?.length) {
      rootsTable.columns = [
        { id: "path", header: "Folder", accessor: (r) => r.path, sortable: true, width: 300 },
        {
          id: "count",
          header: "Files",
          accessor: (r) => r.count,
          sortable: true,
          width: 80,
          align: "right",
          cell: (r) => String(r.count),
        },
        {
          id: "act",
          header: "",
          sortable: false,
          resizable: false,
          width: 90,
          align: "right",
          cell: (r) => {
            const btn = document.createElement("button");
            btn.className = "remove-root";
            btn.textContent = "Remove";
            btn.addEventListener("click", async () => {
              if (settings.getShareRoots().length <= 1) {
                await alertDialog("You must share at least one folder.", { title: "Wire" });
                return;
              }
              const ok = await confirmDialog(`Remove ${r.path} from your shared folders?`, {
                title: "Stop sharing?",
              });
              if (!ok) return;
              settings.setShareRoots(settings.getShareRoots().filter((x) => x !== r.path));
              library.dropRoot(r.path);
              library.installWatchers();
              renderLibrary();
            });
            return btn;
          },
        },
      ];
    }
    rootsTable.data = roots.map((p) => ({ path: p, count: counts.get(p) || 0 }));
  }

  // ── Transfers ──────────────────────────────────────────────────────

  function transferColumns(peerHeader, direction) {
    return [
      { id: "name", header: "File", accessor: (r) => r.name, sortable: true, width: 200 },
      {
        id: "peer",
        header: peerHeader,
        accessor: (r) => r.peerScreenName || "anon",
        sortable: true,
        width: 110,
      },
      {
        id: "prog",
        header: "Progress",
        sortable: false,
        width: 100,
        accessor: (r) => (r.bytesTotal ? r.bytesSent / r.bytesTotal : 0),
        cell: (r) => progressCell(r.bytesTotal ? Math.min(1, r.bytesSent / r.bytesTotal) : 0),
      },
      {
        id: "speed",
        header: "Speed",
        accessor: (r) => fmtSpeed(r),
        sortable: true,
        width: 80,
        align: "right",
      },
      { id: "status", header: "Status", accessor: (r) => statusText(r), sortable: true, width: 90 },
      {
        id: "act",
        header: "",
        sortable: false,
        resizable: false,
        width: 90,
        align: "right",
        cell: (r) => transferActionsCell(r, direction),
      },
    ];
  }

  function renderTransfers(snap) {
    if (!snap) return;
    if (!downloadsTable || !uploadsTable) return;
    if (!downloadsTable.columns?.length) downloadsTable.columns = transferColumns("From", "download");
    if (!uploadsTable.columns?.length) uploadsTable.columns = transferColumns("To", "upload");
    downloadsTable.data = snap.downloads;
    uploadsTable.data = snap.uploads;
  }

  function transferActionsCell(rec, direction) {
    const wrap = document.createElement("span");
    if (rec.status === "paused" && direction === "download") {
      const r = document.createElement("button");
      r.className = "cancel";
      r.textContent = "Resume";
      r.addEventListener("click", () => transfer.resumeDownload(rec.reqId));
      wrap.appendChild(r);
    }
    if (rec.status === "transferring" || rec.status === "queued") {
      const c = document.createElement("button");
      c.className = "cancel";
      c.textContent = "Cancel";
      c.addEventListener("click", () => {
        if (direction === "upload") transfer.cancelUpload(rec.reqId);
        else transfer.cancelDownload(rec.reqId);
      });
      wrap.appendChild(c);
    }
    if (rec.status === "complete" && direction === "download" && rec.savePath) {
      const o = document.createElement("button");
      o.className = "cancel";
      o.textContent = "Open";
      o.addEventListener("click", () => openSavedFile(rec.savePath));
      wrap.appendChild(o);
    }
    return wrap;
  }

  // ── Lobby ──────────────────────────────────────────────────────────

  function openPeerMenu(ev, pubkey, screenName, group) {
    if (!pubkey) return;
    const items = [
      { label: "Browse Files", action: () => browse.openFor(pubkey) },
      { label: "Message in Buzz", action: () => openImInBuddies(pubkey) },
      { type: "separator" },
      { label: "Add to Hot List", action: () => addToHotList(pubkey, screenName) },
    ];
    if (group?.file?.path) {
      items.push({ type: "separator" });
      items.push({
        label: "Copy Wire Link",
        action: () => copyWireLink(pubkey, group.file.path),
      });
    }
    openMenu({ x: ev.clientX, y: ev.clientY, items });
  }

  function handleWireUrl(url) {
    const m = /^wire:\/\/([0-9a-fA-F]+)\/(.+)$/.exec(url);
    if (!m) {
      alertDialog("Not a valid wire:// URL.", { title: "Wire" });
      return;
    }
    const [, pubkey, encPath] = m;
    const path = decodeURIComponent(encPath);
    const peer = peerState.entryForPubkey(pubkey);
    if (!peer) {
      alertDialog("That peer is not currently online.", { title: "Wire" });
      return;
    }
    transfer.download({
      peerPubkey: pubkey,
      peerScreenName: peer.screenName,
      path,
      name: path.split("/").pop() || "file",
      size: 0,
      hash: null,
    });
    switchTab("transfer");
  }

  function addToHotList(pubkey, screenName) {
    const list = settings.getHotList();
    if (list.some((b) => b.pubkey === pubkey)) return;
    list.push({ pubkey, screenName: screenName || "anon" });
    settings.setHotList(list);
    renderHotList();
  }

  function renderLobbyMembers() {
    if (!lobbyMembersEl) return;
    const list = lobbyMembersEl;
    while (list.firstChild) list.removeChild(list.firstChild);
    const me = currentIdentity();
    if (me) {
      const row = document.createElement("div");
      row.className = "self";
      row.textContent = me.screenName || "me";
      list.appendChild(row);
    }
    const seen = new Set(me?.signingPubkey ? [me.signingPubkey] : []);
    for (const p of peerState.all()) {
      if (seen.has(p.pubkey)) continue;
      seen.add(p.pubkey);
      const row = document.createElement("div");
      row.textContent = p.screenName || "anon";
      list.appendChild(row);
    }
  }

  function sendLobbyMessage() {
    const text = state.lobbyText.trim();
    if (!text) return;
    state.lobbyText = "";
    if (!netReady) return;
    net.sendChat(text);
    lobby.appendLocal(text);
  }

  function renderLobbyScrollback() {
    if (!lobbyScrollback) return;
    const sb = lobbyScrollback;
    const wasNearBottom = sb.scrollHeight - sb.scrollTop - sb.clientHeight < 32;
    while (sb.firstChild) sb.removeChild(sb.firstChild);
    for (const line of lobby.getScrollback()) {
      const div = document.createElement("div");
      div.className = "line" + (line.kind === "self" ? " self" : "");
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = line.screenName || "anon";
      const body = document.createElement("span");
      body.textContent = line.body;
      div.appendChild(who);
      div.appendChild(body);
      sb.appendChild(div);
    }
    if (wasNearBottom) sb.scrollTop = sb.scrollHeight;
  }

  // ── Wishlist ───────────────────────────────────────────────────────

  function addWishlistItem() {
    const q = state.wishQuery.trim();
    if (!q) return;
    wishlist.add(q, state.wishKind || null);
    state.wishQuery = "";
  }

  function renderWishlist() {
    if (!wishlistList) return;
    const list = wishlistList;
    const items = settings.getWishlist();
    while (list.firstChild) list.removeChild(list.firstChild);
    for (const w of items) {
      const row = document.createElement("div");
      if (w.hits > 0) row.classList.add("has-hits");

      const text = document.createElement("span");
      text.className = "wish-text";
      text.textContent = w.kind ? `${w.query} · ${w.kind}` : w.query;
      tooltip(text, "Click to run this search");
      text.addEventListener("click", () => {
        state.searchQuery = w.query;
        state.searchKind = w.kind || "";
        wishlist.clearHits(w.id);
        runSearch();
      });
      row.appendChild(text);

      if (w.hits > 0) {
        const badge = document.createElement("span");
        badge.className = "wish-badge";
        badge.textContent = String(w.hits);
        row.appendChild(badge);
      }

      const rm = document.createElement("button");
      rm.className = "wish-remove";
      rm.textContent = "×";
      tooltip(rm, "Remove");
      rm.addEventListener("click", () => wishlist.remove(w.id));
      row.appendChild(rm);
      list.appendChild(row);
    }
    state.wishlistCountText = items.length ? ` (${items.length})` : "";
  }

  // ── Declarative body (pc-ui widgets) ───────────────────────────────

  function WireBody() {
    return VStack(
      { className: "swap-root" },
      Tabs({
        items: [
          { value: "search", label: "Search" },
          { value: "hotlist", label: "Hot List" },
          { value: "library", label: "Library" },
          { value: "transfer", label: "Transfer" },
          { value: "lobby", label: "Lobby" },
        ],
        value: () => state.activeTab,
        onChange: switchTab,
      }),
      SearchPane(),
      HotListPane(),
      LibraryPane(),
      TransferPane(),
      LobbyPane(),
    );
  }

  function SearchPane() {
    return Box(
      {
        className: "swap-pane",
        "data-pane": "search",
        hidden: () => state.activeTab !== "search",
      },
      Box(
        { className: "swap-search-bar" },
        TextField({
          className: "swap-q",
          value: () => state.searchQuery,
          onInput: (v) => {
            state.searchQuery = v;
          },
          onKeyDown: (e) => {
            if (e.key === "Enter") runSearch();
          },
          placeholder: "Search for file name, title, or artist…",
          autocomplete: "off",
          spellcheck: false,
        }),
        Select({
          className: "swap-kind",
          options: [
            { value: "", label: "All Types" },
            { value: "audio", label: "Audio" },
            { value: "image", label: "Image" },
            { value: "video", label: "Video" },
            { value: "doc", label: "Document" },
          ],
          value: () => state.searchKind || "",
          onChange: (v) => {
            state.searchKind = v;
            if (searchState.reqId) runSearch();
            renderResults();
          },
        }),
        Button(
          { className: "swap-go", onClick: runSearch },
          "Search",
        ),
        Button(
          {
            className: "swap-cancel",
            disabled: () => state.cancelDisabled,
            onClick: cancelSearch,
          },
          "Cancel",
        ),
      ),
      Box(
        {
          className: "swap-results",
          ref: (el) => {
            // Build the search-results <table> imperatively — its rows
            // are stamped from renderResults() too, so keeping the
            // skeleton imperative as well avoids two paradigms.
            const table = document.createElement("table");
            table.className = "swap-list";
            const thead = document.createElement("thead");
            const headRow = document.createElement("tr");
            headRow.className = "swap-cols-all";
            for (const [label, cls] of [
              ["File Name", "swap-c-name"],
              ["Size", "swap-c-size"],
              ["Type", "swap-c-type"],
              ["Sources", "swap-c-src"],
              ["User", "swap-c-user"],
              ["Ping", "swap-c-ping"],
            ]) {
              const th = document.createElement("th");
              th.className = cls;
              th.textContent = label;
              headRow.appendChild(th);
            }
            thead.appendChild(headRow);
            table.appendChild(thead);
            const tbody = document.createElement("tbody");
            tbody.className = "swap-rows";
            table.appendChild(tbody);
            el.appendChild(table);
            resultsTable = table;
            resultsThead = headRow;
            resultsTbody = tbody;
          },
        },
        Empty({
          className: "swap-empty",
          overlay: true,
          text: "No results yet. Try a search.",
        }),
      ),
      Box(
        { className: "swap-search-foot" },
        Label({
          className: "swap-result-count",
          text: () => `${state.resultCount} result${state.resultCount === 1 ? "" : "s"}`,
        }),
        Button(
          {
            className: "swap-get",
            disabled: () => state.getDisabled,
            onClick: getSelected,
          },
          "Get Selected File(s)",
        ),
      ),
      Box(
        { className: "swap-wishlist-drawer" },
        Box(
          {
            className: "swap-wishlist-summary",
            onClick: () => {
              state.wishlistOpen = !state.wishlistOpen;
            },
          },
          "Wishlist ",
          Label({ className: "swap-wish-count", text: () => state.wishlistCountText }),
        ),
        Box(
          {
            className: "swap-wishlist-body",
            hidden: () => !state.wishlistOpen,
          },
          VStack({
            className: "swap-wishlist",
            ref: (el) => {
              wishlistList = el;
            },
          }),
          Box(
            { className: "swap-wishlist-add" },
            TextField({
              className: "swap-wish-q",
              value: () => state.wishQuery,
              onInput: (v) => {
                state.wishQuery = v;
              },
              onKeyDown: (e) => {
                if (e.key === "Enter") addWishlistItem();
              },
              placeholder: "Save a search…",
            }),
            Select({
              className: "swap-wish-kind",
              options: [
                { value: "", label: "All Types" },
                { value: "audio", label: "Audio" },
                { value: "image", label: "Image" },
                { value: "video", label: "Video" },
                { value: "doc", label: "Document" },
              ],
              value: () => state.wishKind || "",
              onChange: (v) => {
                state.wishKind = v;
              },
            }),
            Button(
              { className: "swap-wish-add", onClick: addWishlistItem },
              "Add",
            ),
          ),
        ),
      ),
    );
  }

  function HotListPane() {
    return Box(
      {
        className: "swap-pane",
        "data-pane": "hotlist",
        hidden: () => state.activeTab !== "hotlist",
      },
      Box(
        { className: "swap-hotlist-head" },
        Label({
          className: "swap-hotlist-count",
          text: () =>
            `${state.hotlistCount} ${state.hotlistCount === 1 ? "buddy" : "buddies"}`,
        }),
      ),
      VStack({
        className: "swap-hotlist-rows",
        ref: (el) => {
          hotlistList = el;
        },
      }),
      Empty({
        className: "swap-hotlist-empty",
        hidden: () => state.hotlistCount > 0,
        text: "No buddies yet. Right-click a peer in search results to add them.",
      }),
    );
  }

  function LibraryPane() {
    return Box(
      {
        className: "swap-pane",
        "data-pane": "library",
        hidden: () => state.activeTab !== "library",
      },
      Box(
        { className: "swap-library-head" },
        Box(
          { className: "swap-lib-stats" },
          Box(
            { className: "swap-lib-line" },
            "Indexed: ",
            Label({ className: "swap-lib-count", text: () => String(state.libCount) }),
            " files (",
            Label({ className: "swap-lib-bytes", text: () => state.libBytes }),
            ")",
          ),
          Box(
            { className: "swap-lib-line" },
            "Tagged: ",
            Label({ className: "swap-lib-tagged", text: () => String(state.libTagged) }),
            "/",
            Label({ className: "swap-lib-tagged-total", text: () => String(state.libTaggedTotal) }),
            " ",
            Progress({
              className: "swap-lib-progress",
              max: 1,
              value: 0,
              ref: (el) => {
                libProgress = el;
              },
            }),
          ),
          Label({
            className: "swap-lib-line swap-lib-kinds",
            text: () => state.libKinds,
          }),
          Box(
            { className: "swap-lib-line swap-lib-scan-line" },
            "Last scan: ",
            Label({ className: "swap-lib-when", text: () => state.libWhen }),
            " ",
            Label({
              className: "swap-lib-scanning",
              hidden: () => !state.libScanning,
              text: "· scanning…",
            }),
          ),
        ),
        Button(
          { className: "swap-lib-rescan", onClick: () => library.scan() },
          "Rescan",
        ),
      ),
      Table({
        className: "swap-roots",
        persist: "wire.roots",
        ref: (el) => {
          rootsTable = el;
        },
      }),
      Button(
        { className: "swap-add-root", onClick: addShareRoot },
        "Add Folder…",
      ),
    );
  }

  function TransferPane() {
    return Box(
      {
        className: "swap-pane",
        "data-pane": "transfer",
        hidden: () => state.activeTab !== "transfer",
      },
      Box(
        { className: "swap-xf-section" },
        Box({ className: "swap-xf-heading" }, "Downloads"),
        Table({
          className: "swap-downloads",
          persist: "wire.downloads",
          ref: (el) => {
            downloadsTable = el;
          },
        }),
        Empty({
          className: "swap-xf-empty",
          text: "No downloads.",
        }),
      ),
      Box(
        { className: "swap-xf-section" },
        Box({ className: "swap-xf-heading" }, "Uploads"),
        Table({
          className: "swap-uploads",
          persist: "wire.uploads",
          ref: (el) => {
            uploadsTable = el;
          },
        }),
        Empty({
          className: "swap-xf-empty",
          text: "No uploads.",
        }),
      ),
      Box(
        { className: "swap-xf-foot" },
        Button(
          { className: "swap-xf-clear", onClick: () => transfer.clearCompleted() },
          "Clear Completed",
        ),
      ),
    );
  }

  function LobbyPane() {
    return Box(
      {
        className: "swap-pane",
        "data-pane": "lobby",
        hidden: () => state.activeTab !== "lobby",
      },
      Box(
        { className: "swap-lobby-banner" },
        "Public room. Everyone running Wire can read what you type here.",
      ),
      Box(
        { className: "swap-lobby-body" },
        Box({
          className: "swap-lobby-scrollback",
          "aria-live": "polite",
          ref: (el) => {
            lobbyScrollback = el;
          },
        }),
        VStack({
          className: "swap-lobby-members",
          ref: (el) => {
            lobbyMembersEl = el;
          },
        }),
      ),
      Box(
        { className: "swap-lobby-composer" },
        TextArea({
          className: "swap-lobby-text",
          rows: 2,
          value: () => state.lobbyText,
          onInput: (v) => {
            state.lobbyText = v;
          },
          onKeyDown: (e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              sendLobbyMessage();
            }
          },
          placeholder: "Say something to the room…",
        }),
        Button(
          { className: "swap-lobby-send", onClick: sendLobbyMessage },
          "Send",
        ),
      ),
    );
  }

  return { show, hide, isVisible, onQuit };
}

// ── Module-level helpers (no closure deps) ─────────────────────────

function appendHeaders(thead, cols) {
  for (const [label, cls] of cols) {
    const th = document.createElement("th");
    th.className = cls;
    th.textContent = label;
    thead.appendChild(th);
  }
}
function tdAppend(tr, text, cls) {
  const td = document.createElement("td");
  td.className = cls;
  td.textContent = text;
  tr.appendChild(td);
}
function fmtTime(sec) {
  if (!sec || !isFinite(sec)) return "";
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = (s % 60).toString().padStart(2, "0");
  return m + ":" + r;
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
function fmtSpeed(rec) {
  const bps = transfer.speedBps(rec);
  if (!bps) return "";
  return fmtBytes(bps) + "/s";
}
function statusText(rec) {
  switch (rec.status) {
    case "queued":
      return rec.queuePos ? `Queued #${rec.queuePos}` : "Queued";
    case "transferring":
      return "Transferring";
    case "paused":
      return "Paused";
    case "complete":
      return "Complete";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return "Failed" + (rec.errorCode ? ` (${rec.errorCode})` : "");
    default:
      return rec.status || "";
  }
}
function progressCell(pct) {
  const p = document.createElement("progress");
  p.max = 1;
  p.value = pct;
  return p;
}
function copyWireLink(pubkey, path) {
  const url = "wire://" + pubkey + "/" + encodeURIComponent(path);
  try {
    navigator.clipboard?.writeText(url);
  } catch {}
}
async function openSavedFile(savePath) {
  try {
    const { stat } = await import("../../vfs/index.js");
    const entry = await stat(savePath);
    if (!entry) return;
    const { openEntry } = await import("../../file-opener.js");
    await openEntry(entry);
  } catch (e) {
    console.warn("[wire] openSavedFile failed", e);
  }
}
async function openImInBuddies(pubkey) {
  try {
    const buddies = await loadAppModule("buddies");
    if (typeof buddies.openIm === "function") buddies.openIm(pubkey);
    else if (typeof buddies.show === "function") await buddies.show();
  } catch (e) {
    console.warn("[wire] could not open Buddies IM", e);
  }
}

