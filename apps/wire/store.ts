import { writeSystemClipboardOrThrow } from "../../sdk/system/clipboard/writer.ts";
// store.ts — Wire's reactive domain model. DOM-free (no-DOM gate): it bridges
// the sibling `apps/wire/*.js` services (net, transfer, library, lobby,
// wishlist, peer-state, settings) to Solid signals the toolkit view renders,
// and owns the live search state (grouped hits + multi-selection). The view
// (view.ts) wraps these selectors in `each()`/`bindData`/`bindText` bindings;
// index.ts drives the net/library/transfer lifecycle and flips netReady.
//
// No module-level mutable state: `createWireStore()` builds a fresh instance
// per app launch (the factory-closure rule), so a re-launch starts clean. The
// service modules ARE module singletons (they persist across hide()); the store
// only subscribes to them and disposes those subscriptions on quit.

import { computed, type ReadSignal, signal, type Signal } from "../../sdk/std/signal.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";
import * as settings from "./settings.ts";
import * as library from "./library.ts";
import * as net from "./net.ts";
import * as peerState from "./peer-state.ts";
import * as transfer from "./transfer.ts";
import * as lobby from "./lobby.ts";
import * as wishlist from "./wishlist.ts";
import { formatWireLink, parseWireLink } from "./wire-model.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { itemAt } from "../../sdk/std/array.ts";

// ── Row shapes the view renders ──────────────────────────────────────

export interface SearchRow {
  key: string;
  name: string;
  size: number;
  type: string;
  sources: number;
  user: string;
  /** What to say of a user who has not proven to be who they say, or "". */
  unproven: string;
  userPubkey: string | null;
  peerId: string | null;
  path: string;
  hash: string | null;
  ping: number | null;
  // audio-only
  title: string;
  artist: string;
  album: string;
  durationSec: number | null;
  bitrateKbps: number | null;
}

export interface ContactRow {
  pubkey: string;
  name: string;
  online: boolean;
  unproven: string;
  libCount: number;
}

export interface WishRow {
  id: string;
  query: string;
  kind: string | null;
  hits: number;
  label: string;
}

export interface LobbyLine {
  fromPubkey: string;
  screenName: string;
  body: string;
  kind: string;
}

export interface TransferRow {
  reqId: string;
  name: string;
  peerScreenName: string;
  unproven: string;
  bytesTotal: number;
  bytesSent: number;
  status: string;
  queuePos?: number;
  errorCode?: string;
  /** What a finished download was held against. */
  checkedBy?: "hash" | "size" | null;
  savePath: string | null;
  fraction: number;
  speedBps: number;
}

export interface LibraryStats {
  count: number;
  bytes: number;
  tagged: number;
  taggedTotal: number;
  kinds: string;
  lastScan: number;
  scanning: boolean;
}

export interface RootRow {
  path: string;
  count: number;
}

interface Peer {
  fromPubkey: string;
  screenName: string;
  peerId: string;
}
interface Group {
  key: string;
  file: library.SearchHit;
  peers: Map<string, Peer>;
}

export interface WireStoreOpts {
  /** Ask index.ts to (idempotently) start the network; resolves when ready. */
  ensureNet?: () => Promise<void>;
}

export interface WireStore {
  activeTab: Signal<string>;
  searchKind: Signal<string>;
  netReady: Signal<boolean>;
  /** The current multi-selection set — read in an effect to refresh the
   *  results table's `.is-selected` rowClass without re-setting its data. */
  selected: ReadSignal<Set<string>>;

  // reactive selectors
  searchRows(): SearchRow[];
  resultCount(): number;
  hasSelection(): boolean;
  isSelected(key: string): boolean;
  contacts(): ContactRow[];
  lobbyMembers(): string[];
  lobbyLines(): LobbyLine[];
  wishRows(): WishRow[];
  transfers(): { downloads: TransferRow[]; uploads: TransferRow[] };
  libraryStats(): LibraryStats;
  shareRoots(): RootRow[];

  // search
  runSearch(query: string): Promise<void>;
  cancelSearch(): void;
  searchActive(): boolean;
  toggleSelect(key: string, additive: boolean): void;
  downloadSelected(): boolean;

  // operations
  addToHotList(pubkey: string, screenName?: string): void;
  removeFromHotList(pubkey: string): void;
  addWishlist(query: string, kind: string | null): void;
  removeWishlist(id: string): void;
  clearWishHits(id: string): void;
  sendChat(text: string): void;
  addShareRoot(path: string): void;
  removeShareRoot(path: string): void;
  rootCount(): number;
  rescan(): void;
  clearCompleted(): void;
  resumeDownload(reqId: string): void;
  cancelDownload(reqId: string): void;
  cancelUpload(reqId: string): void;
  downloadFrom(pubkey: string, path: string): boolean;
  copyWireLink(pubkey: string, path: string): void;
  handleWireUrl(url: string): boolean;
  openSavedFile(path: string): void;

  // wiring for index.ts
  bindSubscriptions(): void;
  dispose(): void | Promise<void>;
}

export function createWireStore(opts: WireStoreOpts = {}): WireStore {
  const retirement = new AsyncRetirement();
  let disposed = false;
  let disposal: Promise<void> | null = null;
  const isLive = () => !disposed;
  const activeTab = signal("search");
  const searchKind = signal("");
  const netReady = signal(false);

  // Version signals — bumped by module subscriptions to invalidate selectors.
  const peersV = signal(0);
  const libraryV = signal(0);
  const lobbyV = signal(0);
  const wishlistV = signal(0);
  const searchV = signal(0);
  const transfersSig = signal<ReturnType<typeof transfer.snapshot>>({ uploads: [], downloads: [] });

  const bump = (s: Signal<number>) => {
    s.set(s.get() + 1);
  };

  // Live search state (latest reqId wins).
  let reqId: string | null = null;
  const byKey = new Map<string, Group>();
  const selected = signal<Set<string>>(new Set());
  const searchActive = signal(false);
  const pingedPeers = new Set<string>();

  const cleanups: Array<() => void> = [];

  function bindSubscriptions(): void {
    if (disposed || cleanups.length) return;
    cleanups.push(
      peerState.subscribe(() => {
        bump(peersV);
      }),
    );
    cleanups.push(
      library.subscribe(() => {
        bump(libraryV);
      }),
    );
    cleanups.push(
      lobby.subscribe(() => {
        bump(lobbyV);
      }),
    );
    cleanups.push(
      wishlist.subscribe(() => {
        bump(wishlistV);
      }),
    );
    cleanups.push(
      transfer.subscribe((snap) => {
        transfersSig.set(snap);
      }),
    );
  }

  function dispose(): Promise<void> {
    if (disposal) return disposal;
    disposed = true;
    netReady.set(false);
    searchActive.set(false);
    for (const fn of cleanups) {
      try {
        fn();
      } catch {}
    }
    cleanups.length = 0;
    reqId = null;
    byKey.clear();
    pingedPeers.clear();
    return (disposal = retirement.settled());
  }

  // ── Search ─────────────────────────────────────────────────────────

  async function runSearch(query: string): Promise<void> {
    if (!isLive()) return;
    const q = (query || "").trim();
    if (!q) return;
    if (q.startsWith("wire://")) {
      handleWireUrl(q);
      return;
    }
    if (!netReady.get()) {
      await opts.ensureNet?.();
      if (!isLive() || !netReady.get()) return;
    }
    if (reqId) net.cancelSearch(reqId);
    byKey.clear();
    selected.set(new Set());
    searchActive.set(true);
    bump(searchV);
    const kind = searchKind.get() || null;
    const onHit: Parameters<typeof net.search>[2] = (payload, peerId) => {
      if (payload.reqId !== reqId) return;
      const peer: Peer = {
        fromPubkey: payload.fromPubkey || "",
        screenName: payload.screenName,
        peerId,
      };
      for (const file of payload.files || []) {
        const key = file.hash || `${file.name}|${String(file.size)}`;
        const existing = byKey.get(key);
        if (existing) addSource(existing, peer);
        else byKey.set(key, { key, file, peers: new Map([[peer.fromPubkey, peer]]) });
      }
      bump(searchV);
    };
    const id = net.search(q, kind, onHit);
    reqId = id;
  }

  function cancelSearch(): void {
    if (reqId) net.cancelSearch(reqId);
    reqId = null;
    searchActive.set(false);
  }

  /** One source for each key: whoever has proven it, before anybody who has not. */
  function addSource(g: Group, peer: Peer): void {
    const known = g.peers.get(peer.fromPubkey);
    const proven = ({ peerId, fromPubkey }: Peer) => peerState.isProven(peerId, fromPubkey);
    if (known && proven(known) && !proven(peer)) return;
    g.peers.set(peer.fromPubkey, peer);
  }

  function sortedPeers(g: Group): Peer[] {
    const peers = [...g.peers.values()];
    const doubtful = (peer: Peer) => (peerState.unproven(peer.peerId, peer.fromPubkey) ? 1 : 0);
    peers.sort(
      (a, b) =>
        doubtful(a) - doubtful(b) ||
        (peerState.get(a.peerId)?.lastPing ?? 99999) - (peerState.get(b.peerId)?.lastPing ?? 99999),
    );
    return peers;
  }

  function searchRows(): SearchRow[] {
    searchV.get();
    peersV.get();
    const groups = [...byKey.values()];
    groups.sort((a, b) => a.file.name.localeCompare(b.file.name));
    const rows: SearchRow[] = [];
    for (const g of groups) {
      const peers = sortedPeers(g);
      const primary = itemAt(peers, 0);
      const rtt = primary ? peerState.get(primary.peerId)?.lastPing : undefined;
      const m = library.metaView(g.file.meta);
      const typeText =
        g.file.kind === "image" && m.width
          ? `${String(m.width)}×${String(m.height)}`
          : g.file.ext || g.file.kind;
      rows.push({
        key: g.key,
        name: g.file.name,
        size: g.file.size || 0,
        type: typeText,
        sources: g.peers.size,
        user: primary?.screenName || "?",
        unproven: primary ? peerState.unproven(primary.peerId, primary.fromPubkey) : "",
        userPubkey: primary?.fromPubkey || null,
        peerId: primary?.peerId || null,
        path: g.file.path,
        hash: g.file.hash || null,
        ping: typeof rtt === "number" ? Math.round(rtt) : null,
        title: m.title || g.file.name.replace(/\.[^.]+$/, ""),
        artist: m.artist || "",
        album: m.album || "",
        durationSec: m.durationSec ?? null,
        bitrateKbps: m.bitrateKbps ?? null,
      });
      // Lazy RTT ping of each primary source (re-renders via peersV on pong).
      if (primary?.peerId && !pingedPeers.has(primary.peerId)) {
        pingedPeers.add(primary.peerId);
        retirement.own(net.ping(primary.peerId));
      }
    }
    return rows;
  }

  function resultCount(): number {
    searchV.get();
    return byKey.size;
  }
  function isSelected(key: string): boolean {
    return selected.get().has(key);
  }
  function hasSelection(): boolean {
    return selected.get().size > 0;
  }
  function toggleSelect(key: string, additive: boolean): void {
    const next = new Set(additive ? selected.get() : []);
    if (selected.get().has(key) && (additive || selected.get().size === 1)) next.delete(key);
    else next.add(key);
    selected.set(next);
  }

  function downloadSelected(): boolean {
    let kicked = 0;
    for (const key of selected.get()) {
      const g = byKey.get(key);
      if (!g) continue;
      const primary = itemAt(sortedPeers(g), 0);
      if (!primary) continue;
      transfer.download({
        peerPubkey: primary.fromPubkey,
        peerScreenName: primary.screenName,
        path: g.file.path,
        name: g.file.name,
        size: g.file.size,
        hash: g.file.hash || undefined,
      });
      kicked++;
    }
    return kicked > 0;
  }

  // ── Contacts / lobby ───────────────────────────────────────────────

  function contacts(): ContactRow[] {
    peersV.get();
    wishlistV.get();
    return settings.getHotList().map((b) => {
      const live = peerState.entryForPubkey(b.pubkey);
      return {
        pubkey: b.pubkey,
        name: live?.screenName || b.screenName || "anon",
        online: !!live,
        unproven: live ? peerState.unproven(live.peerId, b.pubkey) : "",
        libCount: live?.libCount || 0,
      };
    });
  }

  function lobbyMembers(): string[] {
    peersV.get();
    const me = currentIdentity();
    const out: string[] = [];
    const seen = new Set<string>();
    if (me) {
      out.push(me.screenName || "me");
      if (me.pubkey) seen.add(me.pubkey);
    }
    for (const p of peerState.all()) {
      if (seen.has(p.pubkey)) continue;
      seen.add(p.pubkey);
      out.push(p.screenName || "anon");
    }
    return out;
  }

  function lobbyLines(): LobbyLine[] {
    lobbyV.get();
    return lobby.getScrollback().map((l) => ({
      fromPubkey: l.fromPubkey,
      screenName: l.screenName || "anon",
      body: l.body,
      kind: l.kind,
    }));
  }

  function sendChat(text: string): void {
    const t = (text || "").trim();
    if (!t || !netReady.get()) return;
    net.sendChat(t);
    lobby.appendLocal(t);
  }

  // ── Wishlist ───────────────────────────────────────────────────────

  function wishRows(): WishRow[] {
    wishlistV.get();
    return settings.getWishlist().map((w) => ({
      id: w.id,
      query: w.query,
      kind: w.kind || null,
      hits: w.hits || 0,
      label: w.kind ? `${w.query} · ${w.kind}` : w.query,
    }));
  }
  function addWishlist(query: string, kind: string | null): void {
    const q = (query || "").trim();
    if (!q) return;
    wishlist.add(q, (kind || null) as string);
  }
  function removeWishlist(id: string): void {
    wishlist.remove(id);
  }
  function clearWishHits(id: string): void {
    wishlist.clearHits(id);
  }

  // ── Transfers ──────────────────────────────────────────────────────

  function toTransferRow(r: transfer.UploadState | transfer.DownloadState): TransferRow {
    return {
      reqId: r.reqId,
      name: r.name,
      peerScreenName: r.peerScreenName || "anon",
      unproven: r.peerId && r.peerPubkey ? peerState.unproven(r.peerId, r.peerPubkey) : "",
      bytesTotal: r.bytesTotal || 0,
      bytesSent: r.bytesSent || 0,
      status: r.status,
      queuePos: "queuePos" in r ? r.queuePos : undefined,
      errorCode: r.errorCode,
      checkedBy: "checkedBy" in r ? r.checkedBy : undefined,
      savePath: "savePath" in r ? r.savePath : null,
      fraction: r.bytesTotal ? Math.min(1, r.bytesSent / r.bytesTotal) : 0,
      speedBps: transfer.speedBps(r),
    };
  }
  function transfers(): { downloads: TransferRow[]; uploads: TransferRow[] } {
    const snap = transfersSig.get();
    peersV.get();
    return {
      downloads: snap.downloads.map(toTransferRow),
      uploads: snap.uploads.map(toTransferRow),
    };
  }
  function clearCompleted(): void {
    transfer.clearCompleted();
  }
  function resumeDownload(reqId2: string): void {
    transfer.resumeDownload(reqId2);
  }
  function cancelDownload(reqId2: string): void {
    transfer.cancelDownload(reqId2);
  }
  function cancelUpload(reqId2: string): void {
    transfer.cancelUpload(reqId2);
  }

  // ── Library / share roots ──────────────────────────────────────────

  function libraryStats(): LibraryStats {
    libraryV.get();
    const cat = library.getCatalog();
    const kinds = library.kindBreakdown();
    const parts: string[] = [];
    for (const [k, n] of Object.entries(kinds)) if (n > 0) parts.push(`${k}: ${String(n)}`);
    return {
      count: library.size(),
      bytes: library.totalBytes(),
      tagged: cat.filter((r) => r.indexState === "done").length,
      taggedTotal: cat.length,
      kinds: parts.join(" · "),
      lastScan: library.lastScan(),
      scanning: library.isScanning(),
    };
  }
  function shareRoots(): RootRow[] {
    libraryV.get();
    const counts = library.rootCounts();
    return settings.getShareRoots().map((p: string) => ({ path: p, count: counts.get(p) || 0 }));
  }
  function rootCount(): number {
    return settings.getShareRoots().length;
  }
  function addShareRoot(path: string): void {
    if (!isLive()) return;
    const roots = settings.getShareRoots();
    if (roots.includes(path)) return;
    settings.setShareRoots([...roots, path]);
    library.installWatchers();
    library.requestScan({ roots: [path] });
    bump(libraryV);
  }
  function removeShareRoot(path: string): void {
    if (!isLive()) return;
    settings.setShareRoots(settings.getShareRoots().filter((x: string) => x !== path));
    library.dropRoot(path);
    library.installWatchers();
    bump(libraryV);
  }
  function rescan(): void {
    if (!isLive()) return;
    library.requestScan();
  }

  // ── Hot list ───────────────────────────────────────────────────────

  function addToHotList(pubkey: string, screenName?: string): void {
    const list = settings.getHotList();
    if (list.some((b) => b.pubkey === pubkey)) return;
    list.push({ pubkey, screenName: screenName || "anon" });
    settings.setHotList(list);
    bump(peersV);
  }
  function removeFromHotList(pubkey: string): void {
    settings.setHotList(settings.getHotList().filter((x) => x.pubkey !== pubkey));
    bump(peersV);
  }

  // ── Downloads by explicit path (peer menu / wire link / browse) ─────

  function downloadFrom(pubkey: string, path: string): boolean {
    const peer = peerState.entryForPubkey(pubkey);
    if (!peer) return false;
    transfer.download({
      peerPubkey: pubkey,
      peerScreenName: peer.screenName,
      path,
      name: path.split("/").pop() || "file",
      size: 0,
      hash: undefined,
    });
    return true;
  }

  function handleWireUrl(url: string): boolean {
    const parsed = parseWireLink(url);
    if (!parsed) return false;
    const ok = downloadFrom(parsed.pubkey, parsed.path);
    if (ok) activeTab.set("transfer");
    return ok;
  }

  function copyWireLink(pubkey: string, path: string): void {
    if (!isLive()) return;
    const owner = retirement;
    try {
      owner.own(writeSystemClipboardOrThrow(formatWireLink(pubkey, path)));
    } catch {}
  }

  function openSavedFile(path: string): void {
    if (!isLive()) return;
    const owner = retirement;
    owner.own(
      (async () => {
        try {
          const { stat } = await import("../../sdk/system/files.ts");
          if (!isLive()) return;
          const entry = await stat(path);
          if (!isLive() || !entry) return;
          const { openEntry } = await import("../../sdk/system/files/opener.ts");
          if (!isLive()) return;
          await openEntry(entry);
        } catch (e) {
          console.warn("[wire] openSavedFile failed", e);
        }
      })(),
    );
  }

  return {
    activeTab,
    searchKind,
    netReady,
    selected,
    searchRows,
    resultCount,
    hasSelection,
    isSelected,
    contacts,
    lobbyMembers,
    lobbyLines,
    wishRows,
    transfers,
    libraryStats,
    shareRoots,
    runSearch,
    cancelSearch,
    searchActive: () => searchActive.get(),
    toggleSelect,
    downloadSelected,
    addToHotList,
    removeFromHotList,
    addWishlist,
    removeWishlist,
    clearWishHits,
    sendChat,
    addShareRoot,
    removeShareRoot,
    rootCount,
    rescan,
    clearCompleted,
    resumeDownload,
    cancelDownload,
    cancelUpload,
    downloadFrom,
    copyWireLink,
    handleWireUrl,
    openSavedFile,
    bindSubscriptions,
    dispose,
  };
}

// Re-export computed for the view to build derived signals without a second
// reactive import.
export { computed };
