// What a computer on YoreNet is called here. Each one chooses its own name, so
// two may want the same one, and a name may look like something else that is
// typed where a computer's name can be. The lobbies ask ComputerNames for the
// name a computer is shown under and found by, as its announcement comes in.
//
// When file sharing is on, the local machine is included in the /Neighbors
// listing (self first), as in classic Network Neighborhood: peers see you, and
// you see yourself.

import { ZONE_SERVICE_LABELS } from "../../vnet/internal/proxy/dns.ts";
import { UNSEEN } from "../../../std/shown-name.ts";

export interface Peer {
  hostname: string;
  pubkey: string;
}

const MAX_NAME = 64;
/** Stands between a name and the start of its computer's key, and nowhere else. */
const MARK = "·";
const FULL_DIGITS = 32;
const KEY_DIGITS = [4, 8, 16, FULL_DIGITS];
/** The mark, and the characters that look like it. */
const MARKS =
  /[·\u0387\u05c5\u0701\u119e\u1427\u16eb\u2022\u2024\u2027\u2219\u22c5\u25cf\u2981\u2e30\u2e31\u2e33\u30fb\ua78f\u{10101}\u{1091f}]/gu;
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

/** What a computer is shown as that has not proven the key it announces: always
 *  with the start of that key, and it takes the name from nobody. */
export function unprovenName(announced: string, pubkey: string): string {
  const first = safeComputerName(announced, pubkey);
  return withKey(nameInLabel(first, pubkey) ?? first, pubkey);
}

/** Whether `asked` names the computer shown as `label`: as shown, or as it calls
 *  itself (`my.mac` for `my-mac`, in an older link). */
export function isNamed(label: string, asked: string): boolean {
  const name = label.toLowerCase();
  if (!name) return false;
  return name === asked.toLowerCase() || name === safeComputerName(asked, "").toLowerCase();
}

/** The computer of `known` that the one shown as `label` could be taken for: it
 *  has the same name and another key. Null where there is none, and for one that
 *  is known itself. */
export function takenFor(label: string, pubkey: string, known: readonly Peer[]): Peer | null {
  if (known.some((each) => each.pubkey === pubkey)) return null;
  const bare = (name: string, key: string) =>
    (nameInLabel(name, key) ?? safeComputerName(name, key)).toLowerCase();
  const name = bare(label, pubkey);
  return known.find((each) => each.hostname && bare(each.hostname, each.pubkey) === name) ?? null;
}

const MAX_HELD = 2000;
const MAX_HELD_BY_PEER = 8;
const LONG_GONE_MS = 24 * 60 * 60_000;

/**
 * Who has which name, by signed announcements. The first computer to announce a
 * name keeps it, also while it goes by another name or is away for less than a
 * day; whoever announces it meanwhile is shown with the start of its key behind
 * it. What is remembered has an end: a connection holds a few names, of which a
 * new one takes the place of the oldest of the same key, never of another's. A
 * computer that finds no room is shown with its key, unlisted.
 */
export class ComputerNames {
  readonly #holders = new Map<string, { pubkey: string; peerId: string; seen: number }>();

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
    const labels = [first, ...KEY_DIGITS.map((digits) => withKey(name, pubkey, digits))];
    for (const label of labels) {
      const key = label.toLowerCase();
      if (key === mine) continue;
      const held = this.#holders.get(key);
      if (held?.pubkey === pubkey) held.seen = now;
      else if (held && now - held.seen <= LONG_GONE_MS) continue;
      else if (!this.#hold(key, pubkey, peerId, now)) break;
      return label;
    }
    return withKey(name, pubkey, FULL_DIGITS);
  }

  #hold(key: string, pubkey: string, peerId: string, now: number): boolean {
    this.#holders.delete(key);
    let oldest: string | undefined;
    let byPeer = 0;
    // In the order they were first held.
    for (const [other, held] of this.#holders) {
      if (held.peerId !== peerId || now - held.seen > LONG_GONE_MS) continue;
      byPeer++;
      if (held.pubkey === pubkey) oldest ??= other;
    }
    if (byPeer >= MAX_HELD_BY_PEER) {
      if (oldest === undefined) return false;
      this.#holders.delete(oldest);
    }
    if (this.#holders.size >= MAX_HELD)
      for (const [other, held] of this.#holders)
        if (now - held.seen > LONG_GONE_MS) this.#holders.delete(other);
    if (this.#holders.size >= MAX_HELD) return false;
    this.#holders.set(key, { pubkey, peerId, seen: now });
    return true;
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
