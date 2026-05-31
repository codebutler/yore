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
//   - Table (search-results columns, transfer downloads/uploads,
//     library roots — Table's IDL setters are imperative).

import { createMutable } from "solid-js";
import {
  importCss,
  VStack,
  Box,
  Label,
  Text,
  TextField,
  TextArea,
  Tabs,
  Progress,
  Empty,
  Select,
  Table,
  styled,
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

// No app-local style.css — every wire-specific rule lives as an inline
// `style: {}` on the widget call site, or as an `el.style.X` write inside
// the imperative renderers (search-results <table>, hot-list rows, lobby
// scrollback, wishlist drawer). Repeating shapes are lifted to module-top
// styled() helpers below; pcui-app-body + the shared base sheets handle
// font + reset.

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

// ── styled() shapes (module-top — repeating composites) ──────────────
// Pc-ui Button doesn't honor a caller `style:` prop (its recipe owns the
// style object outright), so wire's small-padded buttons that previously
// rode on `.swap-go` / `.swap-cancel` / etc. are built as styled(Box) —
// they read like a button but get exactly the chrome we want without
// fighting the recipe.
const SwapButton = styled(Box, {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  appearance: "none",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg))",
  border: "1px solid rgb(var(--c-fg) / 0.4)",
  padding: "3px 10px",
  font: "inherit",
  cursor: "var(--cursor-pointer)",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.2)" },
  // The :disabled pseudo only matches real <button>s. Style the matching
  // dim look via an aria-disabled attribute set by the call site (Search
  // pane sets it from the reactive cancel/get state).
  '&[aria-disabled="true"]': {
    opacity: 0.5,
    cursor: "var(--cursor-not-allowed)",
    pointerEvents: "none",
  },
});

// Cancel/Resume/Open button stamped imperatively into the transfer table's
// action cells. Same shape as the table-roots remove-root button — a slim
// pill of a button. The CSS rule was `.swap-roots .remove-root, .swap-
// downloads .cancel, .swap-uploads .cancel` so they shared the look.
const SMALL_ROW_BUTTON_CSS = {
  background: "transparent",
  border: "1px solid rgb(var(--c-fg) / 0.3)",
  color: "rgb(var(--c-fg))",
  cursor: "var(--cursor-pointer)",
  font: "inherit",
  padding: "0 6px",
  marginLeft: "4px",
};

function applySmallRowButtonStyle(btn) {
  Object.assign(btn.style, SMALL_ROW_BUTTON_CSS);
}

// pc-ui's TextField / TextArea / Select widgets render to bare <input> /
// <textarea> / <cb-select> elements that don't accept a `style:` prop,
// so the .swap-q / .swap-wish-q / .swap-lobby-text `flex: 1 1 auto`
// from the old stylesheet has nowhere to live declaratively. The
// minimal answer: a `ref:` callback that writes `flex` straight onto
// the host element on mount. (Width: 100% sidekick because the bare
// <input>'s intrinsic width otherwise wins against flex.)
function flexGrowInput(el) {
  if (!el) return;
  el.style.flex = "1 1 auto";
  el.style.minWidth = "0";
}

// Every tab body is a vertical-flex pane with a tiny gap, scrolls on
// overflow, and shows white-on-themed background. Reused across all
// five panes.
const PANE_STYLE = {
  flex: "1 1 auto",
  overflow: "auto",
  padding: 8,
  background: "var(--bg-window)",
  display: "flex",
  flexDirection: "column",
  gap: 6,
  minHeight: 0,
  // [hidden] is set as an HTML attribute by the `hidden:` reactive prop;
  // browsers honor display:none on it by default, but the nested flex
  // can resurrect layout if the host has its own display rule, so pin
  // it explicitly.
  "&[hidden]": { display: "none" },
};

// Default & audio-mode column widths for the search-results <table>'s
// header + tbody cells. Looked up by the imperative renderers when they
// (re)stamp each <th>/<td>. Keyed by the same css class name the old
// stylesheet used (.swap-c-name, .swap-c-size, …) so the swap is a
// one-for-one replacement.
const RESULT_COL_WIDTHS = {
  default: {
    "swap-c-name": "38%",
    "swap-c-size": "9%",
    "swap-c-type": "9%",
    "swap-c-src": "9%",
    "swap-c-user": "25%",
    "swap-c-ping": "10%",
  },
  audio: {
    "swap-c-title": "26%",
    "swap-c-artist": "18%",
    "swap-c-album": "14%",
    "swap-c-time": "7%",
    "swap-c-bitrate": "7%",
    "swap-c-size": "7%",
    "swap-c-src": "6%",
    "swap-c-user": "9%",
    "swap-c-ping": "6%",
  },
};
const RIGHT_ALIGN_COLS = new Set([
  "swap-c-size",
  "swap-c-src",
  "swap-c-ping",
  "swap-c-time",
  "swap-c-bitrate",
]);

function applyResultTh(th, cls, isAudio) {
  Object.assign(th.style, {
    textAlign: RIGHT_ALIGN_COLS.has(cls) ? "right" : "left",
    background: "rgb(var(--c-fg) / 0.1)",
    borderBottom: "1px solid rgb(var(--c-fg) / 0.3)",
    padding: "2px 6px",
    position: "sticky",
    top: "0",
    fontWeight: "normal",
    color: "rgb(var(--c-fg))",
    width:
      (isAudio ? RESULT_COL_WIDTHS.audio[cls] : RESULT_COL_WIDTHS.default[cls]) || undefined,
  });
}

function applyResultTd(td, cls, isAudio) {
  Object.assign(td.style, {
    padding: "1px 6px",
    borderBottom: "1px solid rgb(var(--c-fg) / 0.08)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    textAlign: RIGHT_ALIGN_COLS.has(cls) ? "right" : "left",
    width:
      (isAudio ? RESULT_COL_WIDTHS.audio[cls] : RESULT_COL_WIDTHS.default[cls]) || undefined,
  });
}

function applyResultTr(tr, { grouped, selected }) {
  if (grouped) tr.style.cursor = "var(--cursor-pointer)";
  else tr.style.cursor = "";
  if (selected) {
    tr.style.background = "rgb(var(--c-accent) / 0.2)";
    tr.dataset.selected = "1";
  } else {
    tr.style.background = "";
    delete tr.dataset.selected;
  }
}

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
    downloadsCount: 0,
    uploadsCount: 0,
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
      styles: [appBodySheet],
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
    const isAudio = kind === "audio";
    while (resultsTbody.firstChild) resultsTbody.removeChild(resultsTbody.firstChild);

    while (resultsThead.firstChild) resultsThead.removeChild(resultsThead.firstChild);
    const headerCols = isAudio
      ? [
          ["Title", "swap-c-title"],
          ["Artist", "swap-c-artist"],
          ["Album", "swap-c-album"],
          ["Time", "swap-c-time"],
          ["Bitrate", "swap-c-bitrate"],
          ["Size", "swap-c-size"],
          ["Sources", "swap-c-src"],
          ["User", "swap-c-user"],
          ["Ping", "swap-c-ping"],
        ]
      : [
          ["File Name", "swap-c-name"],
          ["Size", "swap-c-size"],
          ["Type", "swap-c-type"],
          ["Sources", "swap-c-src"],
          ["User", "swap-c-user"],
          ["Ping", "swap-c-ping"],
        ];
    for (const [label, cls] of headerCols) {
      const th = document.createElement("th");
      th.dataset.col = cls;
      th.textContent = label;
      applyResultTh(th, cls, isAudio);
      resultsThead.appendChild(th);
    }

    const groups = [...searchState.byKey.values()];
    groups.sort((a, b) => a.file.name.localeCompare(b.file.name));

    for (const g of groups) {
      const tr = document.createElement("tr");
      tr.dataset.key = g.key;
      const grouped = g.peers.size > 1;
      const selected = searchState.selected.has(g.key);
      applyResultTr(tr, { grouped, selected });

      const peers = [...g.peers.values()];
      peers.sort(
        (a, b) =>
          (peerState.get(a.peerId)?.lastPing ?? 99999) -
          (peerState.get(b.peerId)?.lastPing ?? 99999),
      );
      const primary = peers[0];
      const rtt = peerState.get(primary?.peerId)?.lastPing;

      if (isAudio) {
        const m = g.file.meta || {};
        tdAppend(tr, m.title || g.file.name.replace(/\.[^.]+$/, ""), "swap-c-title", true);
        tdAppend(tr, m.artist || "", "swap-c-artist", true);
        tdAppend(tr, m.album || "", "swap-c-album", true);
        tdAppend(tr, m.durationSec ? fmtTime(m.durationSec) : "", "swap-c-time", true);
        tdAppend(tr, m.bitrateKbps ? m.bitrateKbps + "k" : "", "swap-c-bitrate", true);
        tdAppend(tr, fmtBytes(g.file.size || 0), "swap-c-size", true);
        tdAppend(tr, String(g.peers.size), "swap-c-src", true);
        tdAppendUser(tr, primary, g, true);
        tdAppend(tr, rtt ? Math.round(rtt) + " ms" : "—", "swap-c-ping", true);
      } else {
        tdAppend(tr, g.file.name, "swap-c-name", false, grouped);
        tdAppend(tr, fmtBytes(g.file.size || 0), "swap-c-size", false);
        const typeText =
          g.file.kind === "image" && g.file.meta?.width
            ? `${g.file.meta.width}×${g.file.meta.height}`
            : g.file.ext || g.file.kind || "";
        tdAppend(tr, typeText, "swap-c-type", false);
        tdAppend(tr, String(g.peers.size), "swap-c-src", false);
        tdAppendUser(tr, primary, g, false);
        tdAppend(tr, rtt ? Math.round(rtt) + " ms" : "—", "swap-c-ping", false);
      }

      tr.addEventListener("click", (e) => {
        if (!(e.ctrlKey || e.metaKey || e.shiftKey)) searchState.selected.clear();
        if (searchState.selected.has(g.key)) searchState.selected.delete(g.key);
        else searchState.selected.add(g.key);
        renderResults();
      });
      // Hover background — the CSS rule was `.swap-list tbody tr:hover`.
      tr.addEventListener("mouseenter", () => {
        if (!tr.dataset.selected) tr.style.background = "rgb(var(--c-accent) / 0.08)";
      });
      tr.addEventListener("mouseleave", () => {
        if (!tr.dataset.selected) tr.style.background = "";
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

  function tdAppendUser(tr, primary, group, isAudio) {
    const td = document.createElement("td");
    applyResultTd(td, "swap-c-user", isAudio);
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
      Object.assign(row.style, {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "4px 8px",
        borderBottom: "1px solid rgb(var(--c-fg) / 0.08)",
        cursor: "var(--cursor-default)",
      });
      row.addEventListener("mouseenter", () => {
        row.style.background = "rgb(var(--c-accent) / 0.1)";
      });
      row.addEventListener("mouseleave", () => {
        row.style.background = "";
      });
      const dot = document.createElement("span");
      Object.assign(dot.style, {
        width: "8px",
        height: "8px",
        borderRadius: "50%",
        background: live ? "#3b3" : "rgb(var(--c-fg) / 0.3)",
        flex: "0 0 auto",
      });
      tooltip(dot, live ? "Online" : "Offline");
      const name = document.createElement("span");
      Object.assign(name.style, { flex: "1 1 auto", color: "rgb(var(--c-fg))" });
      name.textContent = live?.screenName || b.screenName || "anon";
      const lib = document.createElement("span");
      Object.assign(lib.style, { color: "rgb(var(--c-fg) / 0.6)", fontSize: "13px" });
      lib.textContent = live ? `${live.libCount || 0} files` : "offline";
      const rm = document.createElement("button");
      Object.assign(rm.style, {
        background: "transparent",
        border: "none",
        color: "rgb(var(--c-fg) / 0.6)",
        cursor: "var(--cursor-pointer)",
        font: "inherit",
      });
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
            applySmallRowButtonStyle(btn);
            // remove-root used `padding: 1px 6px` instead of the shared 0 6px.
            btn.style.padding = "1px 6px";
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
    state.downloadsCount = snap.downloads?.length ?? 0;
    state.uploadsCount = snap.uploads?.length ?? 0;
  }

  function transferActionsCell(rec, direction) {
    const wrap = document.createElement("span");
    if (rec.status === "paused" && direction === "download") {
      const r = document.createElement("button");
      applySmallRowButtonStyle(r);
      r.textContent = "Resume";
      r.addEventListener("click", () => transfer.resumeDownload(rec.reqId));
      wrap.appendChild(r);
    }
    if (rec.status === "transferring" || rec.status === "queued") {
      const c = document.createElement("button");
      applySmallRowButtonStyle(c);
      c.textContent = "Cancel";
      c.addEventListener("click", () => {
        if (direction === "upload") transfer.cancelUpload(rec.reqId);
        else transfer.cancelDownload(rec.reqId);
      });
      wrap.appendChild(c);
    }
    if (rec.status === "complete" && direction === "download" && rec.savePath) {
      const o = document.createElement("button");
      applySmallRowButtonStyle(o);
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
    const styleMember = (el, self) => {
      Object.assign(el.style, {
        padding: "1px 8px",
        color: "rgb(var(--c-fg))",
        fontWeight: self ? "bold" : "",
      });
    };
    const me = currentIdentity();
    if (me) {
      const row = document.createElement("div");
      styleMember(row, true);
      row.textContent = me.screenName || "me";
      list.appendChild(row);
    }
    const seen = new Set(me?.signingPubkey ? [me.signingPubkey] : []);
    for (const p of peerState.all()) {
      if (seen.has(p.pubkey)) continue;
      seen.add(p.pubkey);
      const row = document.createElement("div");
      styleMember(row, false);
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
      div.style.padding = "1px 0";
      // `.sys`-class lines were dim/italic; `.self` is just a marker (no
      // visual override in the old CSS). System lines come back from
      // lobby.getScrollback() with kind: "sys".
      if (line.kind === "sys") {
        div.style.color = "rgb(var(--c-fg) / 0.5)";
        div.style.fontStyle = "italic";
      }
      const who = document.createElement("span");
      Object.assign(who.style, { color: "rgb(var(--c-accent))", fontWeight: "bold" });
      who.textContent = (line.screenName || "anon") + ": ";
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
      Object.assign(row.style, {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        padding: "2px 4px",
        background: w.hits > 0 ? "rgb(var(--c-accent) / 0.18)" : "",
      });

      const text = document.createElement("span");
      Object.assign(text.style, { flex: "1 1 auto", cursor: "var(--cursor-pointer)" });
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
        Object.assign(badge.style, {
          background: "rgb(var(--c-accent))",
          color: "var(--bg-window)",
          padding: "0 6px",
          borderRadius: "8px",
          fontSize: "12px",
        });
        badge.textContent = String(w.hits);
        row.appendChild(badge);
      }

      const rm = document.createElement("button");
      Object.assign(rm.style, {
        background: "transparent",
        border: "none",
        color: "rgb(var(--c-fg) / 0.6)",
        cursor: "var(--cursor-pointer)",
        font: "inherit",
      });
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
      {
        style: {
          display: "flex",
          flexDirection: "column",
          height: "100%",
          background: "rgb(var(--c-fg) / 0.04)",
          fontSize: 16,
          lineHeight: 1.15,
        },
      },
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
        "data-pane": "search",
        hidden: () => state.activeTab !== "search",
        style: PANE_STYLE,
      },
      Box(
        {
          style: {
            display: "flex",
            gap: 6,
            alignItems: "center",
            flex: "0 0 auto",
          },
        },
        TextField({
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
          ref: flexGrowInput,
        }),
        Select({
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
        SwapButton({ onClick: runSearch }, "Search"),
        SwapButton(
          {
            "aria-disabled": () => (state.cancelDisabled ? "true" : "false"),
            onClick: () => {
              if (!state.cancelDisabled) cancelSearch();
            },
          },
          "Cancel",
        ),
      ),
      Box(
        {
          style: {
            flex: "1 1 auto",
            overflow: "auto",
            border: "1px solid rgb(var(--c-fg) / 0.3)",
            background: "var(--bg-input)",
            minHeight: 120,
            position: "relative",
          },
          ref: (el) => {
            // Build the search-results <table> imperatively — its rows
            // are stamped from renderResults() too, so keeping the
            // skeleton imperative as well avoids two paradigms.
            const table = document.createElement("table");
            Object.assign(table.style, {
              width: "100%",
              borderCollapse: "collapse",
              tableLayout: "fixed",
              fontSize: "15px",
            });
            const thead = document.createElement("thead");
            const headRow = document.createElement("tr");
            for (const [label, cls] of [
              ["File Name", "swap-c-name"],
              ["Size", "swap-c-size"],
              ["Type", "swap-c-type"],
              ["Sources", "swap-c-src"],
              ["User", "swap-c-user"],
              ["Ping", "swap-c-ping"],
            ]) {
              const th = document.createElement("th");
              th.dataset.col = cls;
              th.textContent = label;
              applyResultTh(th, cls, false);
              headRow.appendChild(th);
            }
            thead.appendChild(headRow);
            table.appendChild(thead);
            const tbody = document.createElement("tbody");
            table.appendChild(tbody);
            el.appendChild(table);
            // Hide the cb-empty overlay when results land — reactive via
            // state.resultCount, but Empty's `hidden:` prop handles that
            // outside the table's imperative path.
            resultsTable = table;
            resultsThead = headRow;
            resultsTbody = tbody;
          },
        },
        Empty({
          overlay: true,
          text: "No results yet. Try a search.",
          hidden: () => state.resultCount > 0,
        }),
      ),
      Box(
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flex: "0 0 auto",
          },
        },
        Text(
          { color: "rgb(var(--c-fg) / 0.7)", fontSize: 14 },
          () => `${state.resultCount} result${state.resultCount === 1 ? "" : "s"}`,
        ),
        SwapButton(
          {
            "aria-disabled": () => (state.getDisabled ? "true" : "false"),
            onClick: () => {
              if (!state.getDisabled) getSelected();
            },
          },
          "Get Selected File(s)",
        ),
      ),
      Box(
        {
          style: {
            borderTop: "1px solid rgb(var(--c-fg) / 0.2)",
            paddingTop: 6,
            flex: "0 0 auto",
          },
        },
        Box(
          {
            onClick: () => {
              state.wishlistOpen = !state.wishlistOpen;
            },
            style: {
              cursor: "var(--cursor-pointer)",
              userSelect: "none",
              color: "rgb(var(--c-fg))",
            },
          },
          // The string + reactive Label intermixed pattern doesn't
          // reconcile cleanly in this renderer (text node anchor lost
          // when the reactive child re-runs); compose into a single
          // reactive Text instead.
          Text(null, () => `Wishlist${state.wishlistCountText}`),
        ),
        Box(
          {
            hidden: () => !state.wishlistOpen,
            style: {
              marginTop: 6,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            },
          },
          VStack({
            ref: (el) => {
              wishlistList = el;
            },
            style: { maxHeight: 100, overflow: "auto" },
          }),
          Box(
            { style: { display: "flex", gap: 4 } },
            TextField({
              value: () => state.wishQuery,
              onInput: (v) => {
                state.wishQuery = v;
              },
              onKeyDown: (e) => {
                if (e.key === "Enter") addWishlistItem();
              },
              placeholder: "Save a search…",
              ref: flexGrowInput,
            }),
            Select({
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
            SwapButton({ onClick: addWishlistItem }, "Add"),
          ),
        ),
      ),
    );
  }

  function HotListPane() {
    return Box(
      {
        "data-pane": "hotlist",
        hidden: () => state.activeTab !== "hotlist",
        style: PANE_STYLE,
      },
      Box(
        {
          style: {
            display: "flex",
            justifyContent: "space-between",
            color: "rgb(var(--c-fg) / 0.7)",
          },
        },
        Label({
          text: () =>
            `${state.hotlistCount} ${state.hotlistCount === 1 ? "buddy" : "buddies"}`,
        }),
      ),
      VStack({
        ref: (el) => {
          hotlistList = el;
        },
        style: {
          flex: "1 1 auto",
          overflow: "auto",
          border: "1px solid rgb(var(--c-fg) / 0.3)",
          background: "var(--bg-input)",
        },
      }),
      Empty({
        hidden: () => state.hotlistCount > 0,
        text: "No buddies yet. Right-click a peer in search results to add them.",
      }),
    );
  }

  function LibraryPane() {
    return Box(
      {
        "data-pane": "library",
        hidden: () => state.activeTab !== "library",
        style: PANE_STYLE,
      },
      Box(
        {
          style: {
            display: "flex",
            gap: 12,
            alignItems: "flex-start",
            justifyContent: "space-between",
          },
        },
        Box(
          { style: { flex: "1 1 auto" } },
          // Each lib stat sits on its own line — wrap the reactive Text
          // in a block-level Box so the four lines stack vertically
          // (Text alone is an inline <span>).
          Box(
            { style: { color: "rgb(var(--c-fg))" } },
            Text(null, () => `Indexed: ${state.libCount} files (${state.libBytes})`),
          ),
          Box(
            { style: { color: "rgb(var(--c-fg))", display: "flex", alignItems: "center", gap: 4 } },
            Text(null, () => `Tagged: ${state.libTagged}/${state.libTaggedTotal}`),
            Progress({
              max: 1,
              value: 0,
              ref: (el) => {
                libProgress = el;
              },
              style: { width: 140, height: 8, verticalAlign: "middle" },
            }),
          ),
          Box(
            { style: { color: "rgb(var(--c-fg) / 0.7)", fontSize: 14 } },
            Text(null, () => state.libKinds),
          ),
          Box(
            { style: { color: "rgb(var(--c-fg))" } },
            Text(
              null,
              () =>
                `Last scan: ${state.libWhen}${state.libScanning ? " · scanning…" : ""}`,
            ),
          ),
        ),
        SwapButton({ onClick: () => library.scan() }, "Rescan"),
      ),
      Table({
        persist: "wire.roots",
        ref: (el) => {
          rootsTable = el;
        },
      }),
      SwapButton({ onClick: addShareRoot }, "Add Folder…"),
    );
  }

  function TransferPane() {
    return Box(
      {
        "data-pane": "transfer",
        hidden: () => state.activeTab !== "transfer",
        style: PANE_STYLE,
      },
      Box(
        { style: { display: "flex", flexDirection: "column", gap: 4 } },
        Box(
          { style: { fontSize: 16, color: "rgb(var(--c-fg))" } },
          "Downloads",
        ),
        Table({
          persist: "wire.downloads",
          ref: (el) => {
            downloadsTable = el;
          },
        }),
        Empty({
          text: "No downloads.",
          // The CSS hid this when the downloads table had rows; mirror by
          // tracking the row count in reactive state (renderTransfers sets it).
          hidden: () => state.downloadsCount > 0,
        }),
      ),
      Box(
        { style: { display: "flex", flexDirection: "column", gap: 4 } },
        Box(
          { style: { fontSize: 16, color: "rgb(var(--c-fg))" } },
          "Uploads",
        ),
        Table({
          persist: "wire.uploads",
          ref: (el) => {
            uploadsTable = el;
          },
        }),
        Empty({
          text: "No uploads.",
          hidden: () => state.uploadsCount > 0,
        }),
      ),
      Box(
        { style: { display: "flex", justifyContent: "flex-end" } },
        SwapButton({ onClick: () => transfer.clearCompleted() }, "Clear Completed"),
      ),
    );
  }

  function LobbyPane() {
    return Box(
      {
        "data-pane": "lobby",
        hidden: () => state.activeTab !== "lobby",
        style: PANE_STYLE,
      },
      Box(
        {
          style: {
            background: "rgb(var(--c-accent) / 0.15)",
            color: "rgb(var(--c-fg))",
            padding: "4px 8px",
            border: "1px solid rgb(var(--c-accent) / 0.3)",
            fontSize: 14,
            flex: "0 0 auto",
          },
        },
        "Public room. Everyone running Wire can read what you type here.",
      ),
      Box(
        {
          style: {
            flex: "1 1 auto",
            display: "flex",
            gap: 6,
            minHeight: 0,
          },
        },
        Box({
          "aria-live": "polite",
          ref: (el) => {
            lobbyScrollback = el;
          },
          style: {
            flex: "1 1 auto",
            overflow: "auto",
            border: "1px solid rgb(var(--c-fg) / 0.3)",
            background: "var(--bg-input)",
            padding: "4px 6px",
            minHeight: 0,
          },
        }),
        VStack({
          ref: (el) => {
            lobbyMembersEl = el;
          },
          style: {
            flex: "0 0 160px",
            padding: "4px 0",
            border: "1px solid rgb(var(--c-fg) / 0.3)",
            background: "var(--bg-input)",
            overflow: "auto",
          },
        }),
      ),
      Box(
        {
          style: {
            display: "flex",
            gap: 6,
            flex: "0 0 auto",
          },
        },
        TextArea({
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
          // Same flex-grow trick as the search input — but the lobby
          // textarea ALSO needs its own background / border / padding /
          // resize per the original `.swap-lobby-text` rule, since the
          // base reset doesn't style <textarea>.
          ref: (el) => {
            if (!el) return;
            flexGrowInput(el);
            Object.assign(el.style, {
              background: "var(--bg-input)",
              color: "rgb(var(--c-fg))",
              border: "1px solid rgb(var(--c-fg) / 0.4)",
              padding: "4px 6px",
              font: "inherit",
              resize: "vertical",
            });
          },
        }),
        SwapButton({ onClick: sendLobbyMessage }, "Send"),
      ),
    );
  }


  return { show, hide, isVisible, onQuit };
}

// ── Module-level helpers (no closure deps) ─────────────────────────

// Imperative cell append for the search-results <table>. `isAudio` picks
// the column-width set; `grouped` adds the chevron prefix that the old
// CSS rule (`tr.grouped .swap-c-name::before { content: '▸ ' }`) gave
// only to the file-name cell of a grouped row.
function tdAppend(tr, text, cls, isAudio = false, grouped = false) {
  const td = document.createElement("td");
  applyResultTd(td, cls, isAudio);
  if (grouped && cls === "swap-c-name") {
    const chev = document.createElement("span");
    chev.textContent = "▸ ";
    chev.style.color = "rgb(var(--c-accent))";
    td.appendChild(chev);
    td.appendChild(document.createTextNode(text));
  } else {
    td.textContent = text;
  }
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

