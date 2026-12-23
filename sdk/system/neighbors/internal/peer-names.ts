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
/** Numbers are addresses to some programs, and a key names a computer itself. */
const ADDRESS_OR_KEY = /^(\d+|0x[0-9a-f]*|[0-9a-f]{32}|[0-9a-f]{64})$/i;
const YORE_NAMES = new Set([...ZONE_SERVICE_LABELS, "localhost", "gateway", "internal", "yore"]);

const withKey = (name: string, pubkey: string, digits = 4) => `${name}·${pubkey.slice(0, digits)}`;

/**
 * The name `announced` may stand for here. A dot, a colon or a slash belongs to
 * an address or a path, so it becomes a dash; anything Yore answers itself, a
 * number or a key gets the start of the computer's own key behind it. Spaces,
 * apostrophes and letters of any script stay.
 */
export function safeComputerName(announced: string, pubkey: string): string {
  const name = Array.from(
    announced
      .normalize("NFKC")
      .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "")
      .replace(/[.:/\\\u3002]/g, "-")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, MAX_NAME)
    .join("")
    .trim();
  if (!name) return withKey("Computer", pubkey);
  if (ADDRESS_OR_KEY.test(name) || YORE_NAMES.has(name.toLowerCase())) return withKey(name, pubkey);
  return name;
}

const MAX_HELD = 2000;
const MAX_HELD_BY_ONE = 8;

/**
 * Who has which name, for as long as this desktop runs. The first computer to
 * announce a name keeps it, also while it is away or goes by another name;
 * whoever announces it later is shown with the start of its key behind it.
 */
export class ComputerNames {
  readonly #holders = new Map<string, string>();

  /** The one name `pubkey` goes by when it announces `announced`. `own` is this
   *  desktop's name, which no neighbor gets. */
  label(announced: string, pubkey: string, own?: string): string {
    const name = safeComputerName(announced, pubkey);
    const mine = own === undefined ? undefined : safeComputerName(own, "").toLowerCase();
    for (const label of [name, ...[4, 8, 16].map((digits) => withKey(name, pubkey, digits))]) {
      const key = label.toLowerCase();
      if (key === mine) continue;
      const holder = this.#holders.get(key);
      if (holder === pubkey) return label;
      if (holder === undefined && this.#mayHoldAnother(pubkey)) {
        this.#holders.set(key, pubkey);
        return label;
      }
    }
    return withKey(name, pubkey, 64);
  }

  /** Names come from the network, so what is remembered of them has an end. */
  #mayHoldAnother(pubkey: string): boolean {
    if (this.#holders.size >= MAX_HELD) return false;
    let held = 0;
    for (const holder of this.#holders.values()) if (holder === pubkey) held++;
    return held < MAX_HELD_BY_ONE;
  }
}

// Merge self + remote roster for /Neighbors listing. Self is first when
// present; a duplicate pubkey (shouldn't happen — Trystero doesn't echo
// our hello) is dropped from the remote side.
export function listingPeers(roster: Peer[], self: Peer | null): Peer[] {
  if (!self) return [...roster];
  return [self, ...roster.filter((p) => p.pubkey !== self.pubkey)];
}

/** `{ name → peer }`: of two with one name, the first in the list has it. */
export function buildNameIndex(peers: Peer[]): Map<string, Peer> {
  const names = new ComputerNames();
  return new Map(peers.map((peer) => [names.label(peer.hostname, peer.pubkey), peer]));
}
