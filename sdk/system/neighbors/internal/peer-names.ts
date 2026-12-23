// What a computer on YoreNet is called here. Each one chooses its own name, so
// two may want the same one, and a name may look like something else that is
// typed where a computer's name can be. The lobbies ask ComputerNames for the
// name a computer is shown under and found by, as its announcement comes in.
//
// When file sharing is on, the local machine is included in the /Neighbors
// listing (self first), as in classic Network Neighborhood: peers see you, and
// you see yourself.

import { ZONE_SERVICE_LABELS } from "../../vnet/internal/proxy/dns.ts";

export interface Peer {
  hostname: string;
  pubkey: string;
}

const MAX_NAME = 64;
/** Stands between a name and the start of its computer's key, and nowhere else. */
const MARK = "·";
const KEY_DIGITS = [4, 8, 16, 64];
/** The mark, and the characters that look like it. */
const MARKS =
  /[·\u0387\u05c5\u0701\u119e\u1427\u16eb\u2022\u2024\u2027\u2219\u22c5\u25cf\u2981\u2e30\u2e31\u2e33\u30fb\ua78f\u{10101}\u{1091f}]/gu;
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** Numbers are addresses to some programs, and a key names a computer itself. */
const ADDRESS_OR_KEY = /^(\d+|0x[0-9a-f]*|[0-9a-f]{32}|[0-9a-f]{64})$/i;
const YORE_NAMES = new Set([...ZONE_SERVICE_LABELS, "localhost", "gateway", "internal", "yore"]);

const withKey = (name: string, pubkey: string, digits = 4) =>
  `${name}${MARK}${pubkey.slice(0, digits)}`;

/** `text` without what a computer's name cannot hold, and not too long. */
function plainName(text: string): string {
  const pass = (name: string) =>
    Array.from(
      name
        .replace(UNSEEN, "")
        .normalize("NFKC")
        .replace(/[.:/\\\u3002]/g, "-")
        .replace(MARKS, "-")
        .replace(/\s+/g, " ")
        .trim(),
    )
      .slice(0, MAX_NAME)
      .join("")
      .trim();
  // What one pass takes out can bring two letters together that become one.
  let name = pass(text.slice(0, 1024));
  for (let next = pass(name); next !== name; next = pass(name)) name = next;
  return name;
}

/** The name in a finished label of this computer's own, else null. */
function nameInLabel(label: string, pubkey: string): string | null {
  const at = label.lastIndexOf(MARK);
  const digits = label.slice(at + 1);
  if (at < 1 || !KEY_DIGITS.includes(digits.length) || !pubkey.startsWith(digits)) return null;
  const name = label.slice(0, at);
  return plainName(name) === name ? name : null;
}

/**
 * The name `announced` may stand for here. A dot, a colon or a slash belongs to
 * an address or a path, so it becomes a dash; anything Yore answers itself, a
 * number or a key gets the start of the computer's own key behind it. Spaces,
 * apostrophes and letters of any script stay, and so does a name it gave.
 */
export function safeComputerName(announced: string, pubkey: string): string {
  if (nameInLabel(announced, pubkey) !== null) return announced;
  const name = plainName(announced);
  if (!name) return withKey("Computer", pubkey);
  if (ADDRESS_OR_KEY.test(name) || YORE_NAMES.has(name.toLowerCase())) return withKey(name, pubkey);
  return name;
}

const MAX_HELD = 2000;
const MAX_HELD_BY_PEER = 8;
const LONG_GONE_MS = 24 * 60 * 60_000;

/**
 * Who has which name. The first computer to announce a name keeps it, also while
 * it goes by another name or is away for less than a day; whoever announces it
 * meanwhile is shown with the start of its key behind it.
 *
 * Names come from the network, so what is remembered has an end: a connection
 * holds a few names, its latest, and a full list lets go of the one not heard
 * of for longest.
 */
export class ComputerNames {
  readonly #holders = new Map<string, { pubkey: string; peerId: string; seen: number }>();
  readonly #proven: ComputerNames | undefined;

  /** `proven` are names whose holders showed that the key is theirs: they come
   *  before the ones kept here. */
  constructor(proven?: ComputerNames) {
    this.#proven = proven;
  }

  /** The one name `pubkey` goes by when it announces `announced` over the
   *  connection `peerId`. `own` is this desktop's name, which no neighbor gets. */
  label(
    announced: string,
    pubkey: string,
    {
      peerId = pubkey,
      own,
      now = Date.now(),
    }: { peerId?: string; own?: string; now?: number } = {},
  ): string {
    const first = safeComputerName(announced, pubkey);
    const name = nameInLabel(first, pubkey) ?? first;
    const mine = own === undefined ? undefined : safeComputerName(own, "").toLowerCase();
    for (const label of [first, ...KEY_DIGITS.map((digits) => withKey(name, pubkey, digits))]) {
      const key = label.toLowerCase();
      if (key === mine) continue;
      const proven = this.#proven?.holder(key, now);
      const holder = proven ?? this.holder(key, now);
      if (holder !== undefined && holder !== pubkey) continue;
      this.#hold(key, pubkey, peerId, now);
      return label;
    }
    return withKey(name, pubkey, 64);
  }

  /** The key of the computer that has a name (in lowercase) now. */
  holder(key: string, now = Date.now()): string | undefined {
    const held = this.#holders.get(key);
    return held && now - held.seen <= LONG_GONE_MS ? held.pubkey : undefined;
  }

  #hold(key: string, pubkey: string, peerId: string, now: number): void {
    const held = this.#holders.get(key);
    if (held?.pubkey === pubkey) {
      held.seen = now;
      return;
    }
    const byPeer = [...this.#holders].filter(([, other]) => other.peerId === peerId);
    if (byPeer.length >= MAX_HELD_BY_PEER) this.#letGoOfOldest(byPeer);
    else if (this.#holders.size >= MAX_HELD) this.#letGoOfOldest([...this.#holders]);
    this.#holders.set(key, { pubkey, peerId, seen: now });
  }

  #letGoOfOldest(held: [string, { seen: number }][]): void {
    let oldest = held[0];
    for (const entry of held) if (oldest && entry[1].seen < oldest[1].seen) oldest = entry;
    if (oldest) this.#holders.delete(oldest[0]);
  }
}

// Merge self + remote roster for /Neighbors listing. Self is first when
// present; a duplicate pubkey (shouldn't happen — Trystero doesn't echo
// our hello) is dropped from the remote side.
export function listingPeers(roster: Peer[], self: Peer | null): Peer[] {
  if (!self) return [...roster];
  const me = { ...self, hostname: safeComputerName(self.hostname, self.pubkey) };
  return [me, ...roster.filter((p) => p.pubkey !== self.pubkey)];
}

/**
 * `{ name → peer }` for a roster, whose names are finished labels: each peer is
 * found by the name it is shown under. Of two with one name, the first in the
 * list has it.
 */
export function buildNameIndex(peers: Peer[]): Map<string, Peer> {
  const index = new Map<string, Peer>();
  const taken = new Set<string>();
  for (const peer of peers) {
    const name = nameInLabel(peer.hostname, peer.pubkey) ?? peer.hostname;
    const label =
      [peer.hostname, ...KEY_DIGITS.map((digits) => withKey(name, peer.pubkey, digits))].find(
        (candidate) => !taken.has(candidate.toLowerCase()),
      ) ?? peer.hostname;
    taken.add(label.toLowerCase());
    index.set(label, peer);
  }
  return index;
}
