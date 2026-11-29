// Buzz presence bridge for DOOM.
//
// When the user opts into multiplayer (or is in a match), append a
// `🎮 DOOM` sentinel to their Buzz room list so other signed-on
// buddies can see they're available to play. Buzz's UI already
// renders the per-peer `rooms` array — no Buzz-side changes needed.
//
// Soft-import: if Buzz hasn't been opened this session (or has been
// signed off), this is a no-op. We never force-load Buzz just to
// announce DOOM presence; that would defeat the lazy module philosophy.
//
// States:
//   'idle'      → no sentinel (default; remove DOOM tag)
//   'in-lobby'  → 🎮 DOOM
//   'in-match'  → 🎮 DOOM (match)

const SENTINEL_PREFIX = "🎮 DOOM";

export async function syncBuzzRoom(state: string) {
  try {
    const presenceMod = await import("../../sdk/system/presence.ts");
    const netMod = await import("../../sdk/net/chat/lobby.ts");

    // If Buzz isn't signed on, there's no lobby actions yet and
    // setRoomList queues a broadcast that goes nowhere. That's fine —
    // we still update myRooms so the next sign-on includes the tag.
    const listJoinedRooms: unknown = Reflect.get(netMod, "listJoinedRooms");
    const joinedRooms: unknown =
      typeof listJoinedRooms === "function" ? Reflect.apply(listJoinedRooms, netMod, []) : [];
    if (joinedRooms && !Array.isArray(joinedRooms)) {
      throw new TypeError("Buzz room list is not an array");
    }
    const others = (Array.isArray(joinedRooms) ? joinedRooms : []).filter(
      (room): room is string => typeof room === "string" && !room.startsWith(SENTINEL_PREFIX),
    );

    let sentinel = null;
    if (state === "in-match") sentinel = SENTINEL_PREFIX + " (match)";
    else if (state === "in-lobby") sentinel = SENTINEL_PREFIX;

    presenceMod.setRoomList(sentinel ? [...others, sentinel] : others);
  } catch {
    // Buzz module not available — totally fine. Don't log; this
    // path is the steady-state for users who never open Buzz.
  }
}
