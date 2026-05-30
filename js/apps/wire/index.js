// Swap — P2P file sharing app. Search across peers, browse their shared
// folders, transfer files with resume + queue, public lobby chat.
//
// Standard windowed-app surface: show / hide / isVisible / quit / mount.
// The window mounts once (lazy) and toggles via showWindowGroup /
// hideWindowGroup. Network + library + transfers persist across hide()
// — only quit() tears them down.

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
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
import { loadTemplate } from "../../template-loader.js";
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

function create() {
  // ── State ──────────────────────────────────────────────────────────

  let win = null;
  // The window's shadow content root — every body query goes through this,
  // not the cb-window element (whose light DOM only holds chrome).
  let contentRoot = null;
  let _activeTab = "search";
  let libraryReady = false;
  let netReady = false;
  let bootstrapPromise = null;
  let unsubLibrary = null;
  let unsubPeerState = null;

  // Active search state — latest reqId wins, prior hits are discarded.
  const searchState = {
    reqId: null,
    rows: [],
    byKey: new Map(),
    selected: new Set(),
  };

  const pingedPeers = new Set();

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
      minWidth: 580,
      minHeight: 380,
      isolated: true,
      styles: [styleSheet, tableSheet],
      body: () => loadTemplate("js/apps/wire/template.html", "tpl-wire-main"),
      setup: wireUp,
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
      if (contentRoot) renderLibrary(contentRoot);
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
          renderHotList(contentRoot);
          renderLobbyMembers(contentRoot);
          const n = peerState.all().length;
          if (n > lastPeerCount) {
            lastPeerCount = n;
            if (n > 0) wishlist.onPeerJoin();
          }
        });
      } catch (e) {
        console.warn("[wire] bootstrap failed", e);
        bootstrapPromise = null;
      }
    })();
    return bootstrapPromise;
  }

  // ── Mount ──────────────────────────────────────────────────────────

  function wireUp(mountedWin, root) {
    win = mountedWin;
    contentRoot = root;
    if (!isMobile()) {
      win.style.width = "760px";
      win.style.height = "520px";
    }
    initTabs(root);
    initSearch(root);
    initHotList(root);
    initLibrary(root);
    initTransfer(root);
    initLobby(root);
    initWishlist(root);
  }

  // ── Tab switching ──────────────────────────────────────────────────

  function initTabs(root) {
    const tabs = root.querySelector("cb-tabs");
    tabs?.addEventListener("tab-change", (e) => {
      switchTab(root, /** @type {any} */ (e).detail.value);
    });
  }

  function switchTab(root, name) {
    _activeTab = name;
    const tabs = root.querySelector("cb-tabs");
    if (tabs) /** @type {any} */ (tabs).value = name;
    root.querySelectorAll(".swap-pane").forEach((p) => {
      p.hidden = p.dataset.pane !== name;
    });
  }

  // ── Search tab ─────────────────────────────────────────────────────

  function initSearch(root) {
    const input = root.querySelector(".swap-q");
    const kind = root.querySelector(".swap-kind");
    const go = root.querySelector(".swap-go");
    const cancel = root.querySelector(".swap-cancel");
    const get = root.querySelector(".swap-get");

    function runSearch() {
      const q = input.value.trim();
      if (!q) return;
      if (q.startsWith("wire://")) {
        handleWireUrl(q);
        input.value = "";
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
      renderResults(root);
      cancel.disabled = false;
      get.disabled = true;

      const reqId = net.search(q, kind.value || null, (payload, peerId) => {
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
        renderResults(root);
        for (const file of payload.files || []) void file;
        void peer;
      });
      searchState.reqId = reqId;
    }

    go.addEventListener("click", runSearch);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") runSearch();
    });
    kind.addEventListener("change", () => {
      if (searchState.reqId) runSearch();
    });

    cancel.addEventListener("click", () => {
      if (searchState.reqId) net.cancelSearch(searchState.reqId);
      searchState.reqId = null;
      cancel.disabled = true;
    });

    get.addEventListener("click", () => {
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
      if (kicked > 0) switchTab(root, "transfer");
    });
  }

  function renderResults(root) {
    const tbody = root.querySelector(".swap-rows");
    const thead = root.querySelector(".swap-list thead tr");
    const table = root.querySelector(".swap-list");
    const countEl = root.querySelector(".swap-result-count");
    const kind = root.querySelector(".swap-kind").value || "";
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    table.classList.toggle("cols-audio", kind === "audio");
    while (thead.firstChild) thead.removeChild(thead.firstChild);
    if (kind === "audio") {
      appendHeaders(thead, [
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
      appendHeaders(thead, [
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
        renderResults(root);
      });
      tbody.appendChild(tr);

      if (primary?.peerId && !pingedPeers.has(primary.peerId)) {
        pingedPeers.add(primary.peerId);
        net.ping(primary.peerId).then(() => renderResults(root));
      }
    }

    countEl.textContent = `${groups.length} result${groups.length === 1 ? "" : "s"}`;
    root.querySelector(".swap-get").disabled = searchState.selected.size === 0;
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

  // ── Hot List tab ───────────────────────────────────────────────────

  function initHotList(root) {
    renderHotList(root);
  }

  function renderHotList(root) {
    const list = root.querySelector(".swap-hotlist-rows");
    const empty = root.querySelector(".swap-hotlist-empty");
    const countEl = root.querySelector(".swap-hotlist-count");
    const buddies = settings.getHotList();

    while (list.firstChild) list.removeChild(list.firstChild);
    for (const b of buddies) {
      const live = peerState.entryForPubkey(b.pubkey);
      const li = document.createElement("li");
      if (live) li.classList.add("online");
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
        renderHotList(root);
      });
      li.appendChild(dot);
      li.appendChild(name);
      li.appendChild(lib);
      li.appendChild(rm);
      li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openPeerMenu(e, b.pubkey, b.screenName, null);
      });
      li.addEventListener("dblclick", () => browse.openFor(b.pubkey));
      list.appendChild(li);
    }
    countEl.textContent = `${buddies.length} ${buddies.length === 1 ? "buddy" : "buddies"}`;
    empty.hidden = buddies.length > 0;
  }

  // ── Library tab ────────────────────────────────────────────────────

  function initLibrary(root) {
    const addBtn = root.querySelector(".swap-add-root");
    const rescanBtn = root.querySelector(".swap-lib-rescan");

    addBtn.addEventListener("click", async () => {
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
      renderLibrary(root);
    });

    rescanBtn.addEventListener("click", () => {
      library.scan();
    });

    renderLibrary(root);
  }

  function renderLibrary(root) {
    root.querySelector(".swap-lib-count").textContent = String(library.size());
    root.querySelector(".swap-lib-bytes").textContent = fmtBytes(library.totalBytes());
    const cat = library.getCatalog();
    const tagged = cat.filter((r) => r.indexState === "done").length;
    root.querySelector(".swap-lib-tagged").textContent = String(tagged);
    root.querySelector(".swap-lib-tagged-total").textContent = String(cat.length);
    const prog = root.querySelector(".swap-lib-progress");
    prog.max = Math.max(1, cat.length);
    prog.value = tagged;

    const kinds = library.kindBreakdown();
    const parts = [];
    for (const [k, n] of Object.entries(kinds)) {
      if (n > 0) parts.push(`${k}: ${n}`);
    }
    root.querySelector(".swap-lib-kinds").textContent = parts.length ? parts.join(" · ") : "";

    const ts = library.lastScan();
    root.querySelector(".swap-lib-when").textContent = ts
      ? new Date(ts).toLocaleTimeString()
      : "never";
    root.querySelector(".swap-lib-scanning").hidden = !library.isScanning();

    const table = /** @type {any} */ (root.querySelector(".swap-roots"));
    const roots = settings.getShareRoots();
    const counts = library.rootCounts();
    if (!table.columns?.length) {
      table.columns = [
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
              renderLibrary(root);
            });
            return btn;
          },
        },
      ];
    }
    table.data = roots.map((p) => ({ path: p, count: counts.get(p) || 0 }));
  }

  // ── Transfer tab ───────────────────────────────────────────────────

  function initTransfer(root) {
    const clear = root.querySelector(".swap-xf-clear");
    clear.addEventListener("click", () => transfer.clearCompleted());
    transfer.subscribe((snap) => renderTransfers(root, snap));
  }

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

  function renderTransfers(root, snap) {
    if (!snap) return;
    const dl = /** @type {any} */ (root.querySelector(".swap-downloads"));
    const up = /** @type {any} */ (root.querySelector(".swap-uploads"));
    if (!dl.columns?.length) dl.columns = transferColumns("From", "download");
    if (!up.columns?.length) up.columns = transferColumns("To", "upload");
    dl.data = snap.downloads;
    up.data = snap.uploads;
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

  // ── Lobby tab ──────────────────────────────────────────────────────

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
    if (contentRoot) switchTab(contentRoot, "transfer");
  }

  function addToHotList(pubkey, screenName) {
    const list = settings.getHotList();
    if (list.some((b) => b.pubkey === pubkey)) return;
    list.push({ pubkey, screenName: screenName || "anon" });
    settings.setHotList(list);
    if (contentRoot) renderHotList(contentRoot);
  }

  function renderLobbyMembers(root) {
    const ul = root.querySelector(".swap-lobby-members");
    if (!ul) return;
    while (ul.firstChild) ul.removeChild(ul.firstChild);
    const me = currentIdentity();
    if (me) {
      const li = document.createElement("li");
      li.className = "self";
      li.textContent = me.screenName || "me";
      ul.appendChild(li);
    }
    const seen = new Set(me?.signingPubkey ? [me.signingPubkey] : []);
    for (const p of peerState.all()) {
      if (seen.has(p.pubkey)) continue;
      seen.add(p.pubkey);
      const li = document.createElement("li");
      li.textContent = p.screenName || "anon";
      ul.appendChild(li);
    }
  }

  function initLobby(root) {
    const ta = root.querySelector(".swap-lobby-text");
    const sendBtn = root.querySelector(".swap-lobby-send");

    function doSend() {
      const text = ta.value.trim();
      if (!text) return;
      ta.value = "";
      if (!netReady) return;
      net.sendChat(text);
      lobby.appendLocal(text);
    }

    sendBtn.addEventListener("click", doSend);
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        doSend();
      }
    });

    lobby.subscribe(() => renderLobbyScrollback(root));
    renderLobbyMembers(root);
  }

  function renderLobbyScrollback(root) {
    const sb = root.querySelector(".swap-lobby-scrollback");
    if (!sb) return;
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

  // ── Wishlist drawer ────────────────────────────────────────────────

  function initWishlist(root) {
    const addBtn = root.querySelector(".swap-wish-add");
    const qInput = root.querySelector(".swap-wish-q");
    const kSel = root.querySelector(".swap-wish-kind");

    addBtn.addEventListener("click", () => {
      const q = qInput.value.trim();
      if (!q) return;
      wishlist.add(q, kSel.value || null);
      qInput.value = "";
    });
    qInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") addBtn.click();
    });

    wishlist.subscribe(() => renderWishlist(root));
    renderWishlist(root);
  }

  function renderWishlist(root) {
    const list = root.querySelector(".swap-wishlist");
    const countEl = root.querySelector(".swap-wish-count");
    const items = settings.getWishlist();
    while (list.firstChild) list.removeChild(list.firstChild);
    for (const w of items) {
      const li = document.createElement("li");
      if (w.hits > 0) li.classList.add("has-hits");

      const text = document.createElement("span");
      text.className = "wish-text";
      text.textContent = w.kind ? `${w.query} · ${w.kind}` : w.query;
      tooltip(text, "Click to run this search");
      text.addEventListener("click", () => {
        const q = root.querySelector(".swap-q");
        const k = root.querySelector(".swap-kind");
        q.value = w.query;
        k.value = w.kind || "";
        wishlist.clearHits(w.id);
        root.querySelector(".swap-go").click();
      });
      li.appendChild(text);

      if (w.hits > 0) {
        const badge = document.createElement("span");
        badge.className = "wish-badge";
        badge.textContent = String(w.hits);
        li.appendChild(badge);
      }

      const rm = document.createElement("button");
      rm.className = "wish-remove";
      rm.textContent = "×";
      tooltip(rm, "Remove");
      rm.addEventListener("click", () => wishlist.remove(w.id));
      li.appendChild(rm);
      list.appendChild(li);
    }
    countEl.textContent = items.length ? ` (${items.length})` : "";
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

// Routed through pc-ui's defineLegacyApp adapter (multi-instance mode)
// — each registry.create() call invokes the local create() factory so
// per-instance closure state stays per-instance. Mount sites in this
// file still call mountWindow directly.
import { defineLegacyApp as __defineLegacyApp } from "pc-ui";
export const { create: __create } = __defineLegacyApp({
  mode: "multi-instance",
  id: "wire",
  title: "Wire",
  api: create,
});
export { __create as create };
