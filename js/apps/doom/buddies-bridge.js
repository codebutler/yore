// Buddies presence bridge for DOOM.
//
// When the user opts into multiplayer (or is in a match), append a
// `🎮 DOOM` sentinel to their Buddies room list so other signed-on
// buddies can see they're available to play. Buddies' UI already
// renders the per-peer `rooms` array — no Buddies-side changes needed.
//
// Soft-import: if Buddies hasn't been opened this session (or has been
// signed off), this is a no-op. We never force-load Buddies just to
// announce DOOM presence; that would defeat the lazy module philosophy.
//
// States:
//   'idle'      → no sentinel (default; remove DOOM tag)
//   'in-lobby'  → 🎮 DOOM
//   'in-match'  → 🎮 DOOM (match)

const SENTINEL_PREFIX = "🎮 DOOM";

export async function syncBuddiesRoom(state) {
  try {
    const presenceMod = await import("../buddies/presence.js");
    const netMod = await import("../buddies/net.js");

    // If Buddies isn't signed on, there's no lobby actions yet and
    // setRoomList queues a broadcast that goes nowhere. That's fine —
    // we still update myRooms so the next sign-on includes the tag.
    const others = (netMod.listJoinedRooms?.() || []).filter(
      (r) => !String(r).startsWith(SENTINEL_PREFIX),
    );

    let sentinel = null;
    if (state === "in-match") sentinel = SENTINEL_PREFIX + " (match)";
    else if (state === "in-lobby") sentinel = SENTINEL_PREFIX;

    presenceMod.setRoomList(sentinel ? [...others, sentinel] : others);
  } catch (err) {
    // Buddies module not available — totally fine. Don't log; this
    // path is the steady-state for users who never open Buddies.
  }
}
