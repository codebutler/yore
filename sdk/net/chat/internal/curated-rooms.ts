// Curated chat rooms baked into the app. These appear in the Buddy List
// "Chat Rooms" section even when empty, and have a hardcoded owner pubkey
// — only signed actions from that key are accepted as `topic` or `kick`.
//
// Room slugs are sent over the wire to public BitTorrent trackers, so we
// keep them generic ('lobby'). The display label is local-only and can
// be anything.
//
// To take ownership of the lobby: open the site, look in the JS console
// for the line "your signing pubkey is: <hex>", and paste it below.

export const CURATED_ROOMS: Record<
  string,
  { label: string; description: string; ownerPubkey: string }
> = {
  lobby: {
    label: "#lobby",
    description: "the main room",
    ownerPubkey: "",
  },
};

export function isCurated(slug: string) {
  return Object.prototype.hasOwnProperty.call(CURATED_ROOMS, slug);
}

export function curatedOwner(slug: string) {
  return CURATED_ROOMS[slug]?.ownerPubkey || null;
}
