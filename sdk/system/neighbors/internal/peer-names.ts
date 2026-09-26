// Display-name resolution for the /Neighbors folder. Each peer is shown
// as a subfolder named after its hostname; the 4-hex suffix in hostnames
// is designed to make collisions astronomically rare, but we still guard
// against them so two peers with identical hostnames don't render as one
// folder.
//
// On a collision, the second-and-later peers get a "·<short-pubkey>"
// suffix so their paths remain unique and stable per session.
//
// When file sharing is on, the local machine is included in the listing
// (self first) so /Neighbors mirrors classic Network Neighborhood — peers
// see you, and you see yourself. Collision suffixes still apply if a
// remote peer shares your hostname.

export interface Peer {
  hostname: string;
  pubkey: string;
}

export function uniqueFolderName(self: Peer, others: Peer[]) {
  // self: { hostname, pubkey }
  // others: array of { hostname, pubkey } already placed
  const collision = others.some(
    (o: Peer) => o.hostname === self.hostname && o.pubkey !== self.pubkey,
  );
  if (!collision) return self.hostname;
  const short = (self.pubkey || "").slice(0, 4);
  return short ? `${self.hostname}·${short}` : self.hostname;
}

// Merge self + remote roster for /Neighbors listing. Self is first when
// present; a duplicate pubkey (shouldn't happen — Trystero doesn't echo
// our hello) is dropped from the remote side.
export function listingPeers(roster: Peer[], self: Peer | null): Peer[] {
  if (!self) return [...roster];
  return [self, ...roster.filter((p) => p.pubkey !== self.pubkey)];
}

// Build a {folderName → peer} map from a roster, applying collision
// suffixes in stable pubkey order so the assignment is deterministic.
export function buildNameIndex(roster: Peer[]) {
  const peers = [...roster].sort((a, b) => (a.pubkey || "").localeCompare(b.pubkey || ""));
  const placed: Peer[] = [];
  const byName = new Map<string, Peer>();
  for (const p of peers) {
    const name = uniqueFolderName(p, placed);
    placed.push(p);
    byName.set(name, p);
  }
  return byName;
}
