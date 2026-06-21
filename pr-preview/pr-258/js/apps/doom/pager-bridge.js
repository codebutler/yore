// Pager presence bridge for DOOM.
//
// When the user opts into multiplayer (or is in a match), append a
// `🎮 DOOM` sentinel to their Pager room list so other signed-on
// buddies can see they're available to play. Pager's UI already
// renders the per-peer `rooms` array — no Pager-side changes needed.
//
// Soft-import: if Pager hasn't been opened this session (or has been
// signed off), this is a no-op. We never force-load Pager just to
// announce DOOM presence; that would defeat the lazy module philosophy.
//
// States:
//   'idle'      → no sentinel (default; remove DOOM tag)
//   'in-lobby'  → 🎮 DOOM
//   'in-match'  → 🎮 DOOM (match)

const SENTINEL_PREFIX = "🎮 DOOM";

export async function syncPagerRoom(state) {
  try {
    const presenceMod = await import("../../pager/presence.js");
    const netMod = await import("../../pager/net.js");

    // If Pager isn't signed on, there's no lobby actions yet and
    // setRoomList queues a broadcast that goes nowhere. That's fine —
    // we still update myRooms so the next sign-on includes the tag.
    const others = (netMod.listJoinedRooms?.() || []).filter(
      (r) => !String(r).startsWith(SENTINEL_PREFIX),
    );

    let sentinel = null;
    if (state === "in-match") sentinel = SENTINEL_PREFIX + " (match)";
    else if (state === "in-lobby") sentinel = SENTINEL_PREFIX;

    presenceMod.setRoomList(sentinel ? [...others, sentinel] : others);
  } catch {
    // Pager module not available — totally fine. Don't log; this
    // path is the steady-state for users who never open Pager.
  }
}
