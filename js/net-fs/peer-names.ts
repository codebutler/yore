// Display-name resolution for the /Network folder. Each peer is shown
// as a subfolder named after its hostname; the 4-hex suffix in hostnames
// is designed to make collisions astronomically rare, but we still guard
// against them so two peers with identical hostnames don't render as one
// folder.
//
// On a collision, the second-and-later peers get a "·<short-pubkey>"
// suffix so their paths remain unique and stable per session.

interface Peer {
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

// Build a {folderName → pubkey} map from a roster, applying collision
// suffixes in stable pubkey order so the assignment is deterministic.
export function buildNameIndex(roster: Peer[]) {
  const peers = [...roster].sort((a, b) => (a.pubkey || "").localeCompare(b.pubkey || ""));
  const placed = [];
  const byName = new Map();
  for (const p of peers) {
    const name = uniqueFolderName(p, placed);
    placed.push(p);
    byName.set(name, p);
  }
  return byName;
}
