export class WatchTable {
  private watches = new Map<string, Set<string>>();

  watch(peerId: string, dir: string) {
    let dirs = this.watches.get(peerId);
    if (!dirs) this.watches.set(peerId, (dirs = new Set()));
    dirs.add(dir);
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
