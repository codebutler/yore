export class WatchTable {
  private watches = new Map<string, Set<string>>();

  watch(peerId: string, dir: string) {
    let dirs = this.watches.get(peerId);
    if (!dirs) this.watches.set(peerId, (dirs = new Set()));
    dirs.add(dir);
  }

  /** Drops a peer's watches on `dir` and every folder below it ("/": all). */
  unwatch(peerId: string, dir: string) {
    const dirs = this.watches.get(peerId);
    if (!dirs) return;
    for (const d of dirs) {
      if (dir === "/" || d === dir || d.startsWith(dir + "/")) dirs.delete(d);
    }
    if (dirs.size === 0) this.watches.delete(peerId);
  }

  peersWatching(dir: string) {
    const peers: string[] = [];
    for (const [peerId, dirs] of this.watches) {
      if (dirs.has(dir)) peers.push(peerId);
    }
    return peers;
  }

  purgePeer(peerId: string) {
    this.watches.delete(peerId);
  }

  clear() {
    this.watches.clear();
  }
}

export class EventCoalescer {
  private pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private delayMs: number,
    private emit: (peerId: string, dir: string, kind: string) => void,
  ) {}

  push(peerId: string, dir: string, kind: string) {
    const key = peerId + "\0" + dir;
    const old = this.pending.get(key);
    if (old) clearTimeout(old);
    this.pending.set(
      key,
      setTimeout(() => {
        this.pending.delete(key);
        this.emit(peerId, dir, kind);
      }, this.delayMs),
    );
  }

  clear() {
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }
}

/** The client's side of watches: what this desktop has open on each peer —
 *  "/" while connected (its share list) and each mounted share's root. A
 *  peer's change event is heard only for what is open here, so a peer that
 *  keeps pushing after an unmount (one that predates KIND_UNWATCH) is not
 *  heard. */
export class OpenFolders {
  private open = new Map<string, Set<string>>();

  add(pubkey: string, path: string) {
    let paths = this.open.get(pubkey);
    if (!paths) this.open.set(pubkey, (paths = new Set()));
    paths.add(path);
  }

  /** Closes `path` and everything below it ("/": all of the peer). */
  remove(pubkey: string, path: string) {
    const paths = this.open.get(pubkey);
    if (!paths) return;
    for (const p of paths) {
      if (path === "/" || p === path || p.startsWith(path + "/")) paths.delete(p);
    }
    if (paths.size === 0) this.open.delete(pubkey);
  }

  /** Whether a change event for `dir` concerns something open: "/" (the
   *  share list) while connected, anything else inside a mounted share. */
  hears(pubkey: string, dir: string): boolean {
    const paths = this.open.get(pubkey);
    if (!paths) return false;
    if (dir === "/") return paths.has("/");
    for (const p of paths) if (p !== "/" && (dir === p || dir.startsWith(p + "/"))) return true;
    return false;
  }

  clear() {
    this.open.clear();
  }
}
