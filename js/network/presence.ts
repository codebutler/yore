// Reusable peer-discovery presence protocol. Every app that uses
// Trystero ends up writing the same dance: build a payload, broadcast
// it on join, retry a few times in case the data channel is settling,
// send a heartbeat in case all retries miss. This module captures that
// dance in one place so apps just provide their payload + recv handler.
//
// Usage:
//   const presence = installPresenceProtocol(room, {
//     action: 'presence',     // optional, defaults shown
//     heartbeatMs: 15_000,    // periodic re-announce to catch missed joins
//     retryDelays: [100, 1500, 5000], // post-join retry schedule (ms)
//     build:  async () => ({ name, status, ts: Date.now() }),
//     recv:   (payload, peerId) => updateRoster(payload, peerId),
//   });
//   // Force an immediate re-announce (e.g. after the user changes a
//   // shared field like their screen name — don't wait for heartbeat):
//   presence.announce();
//   // …later, when leaving the room:
//   presence.stop();
//
// Flow on peer-join: SINGLE targeted send to that peer (fast path),
// followed by N broadcast retries (safety net). Receiver should dedupe
// on its own (e.g., by ts or by pubkey+ts) since these duplicate by
// design. Heartbeat broadcasts at a regular interval so even fully-
// dropped joins still resolve within heartbeatMs.

const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_RETRY_DELAYS = [100, 1500, 5000];

export function installPresenceProtocol(room, opts) {
  const {
    action = "presence",
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    retryDelays = DEFAULT_RETRY_DELAYS,
    build,
    recv,
  } = opts || {};
  if (!room) throw new Error("installPresenceProtocol: room is required");
  if (typeof build !== "function") throw new Error("installPresenceProtocol: build is required");

  const [sendPresence, recvPresence] = room.makeAction(action);

  // Per-room state. Cleared by stop().
  const retryTimers = new Set();
  let heartbeatTimer: number = null;
  let stopped = false;

  async function announce(targetPeerId: undefined) {
    if (stopped) return;
    try {
      const payload = await build();
      if (payload == null || stopped) return;
      sendPresence(payload, targetPeerId);
    } catch (e) {
      console.warn("[presence:" + action + "] announce failed:", e);
    }
  }

  // recv is optional — apps that already wire their own action recv
  // handler (e.g. Buzz's chat rooms wiring recvPresence via a central
  // wireActions function) just pass build/no-recv and continue handling
  // incoming presence on their own dispatcher.
  if (typeof recv === "function") recvPresence(recv);

  room.onPeerJoin((peerId: any) => {
    if (stopped) return;
    // Fast path: targeted hello to the peer who just appeared.
    announce(peerId);
    // Safety-net broadcasts at increasing delays. Receiver dedupes,
    // so duplicates are harmless.
    for (const delay of retryDelays) {
      const t = setTimeout(() => {
        retryTimers.delete(t);
        announce();
      }, delay);
      retryTimers.add(t);
    }
  });

  // Initial broadcast — covers peers already in the room when we joined
  // (onPeerJoin doesn't fire for those).
  announce();

  // Heartbeat as backstop. Cheap relative to gameplay traffic.
  heartbeatTimer = setInterval(() => announce(), heartbeatMs);

  return {
    // Force an immediate broadcast (or targeted send if a peerId is
    // passed). Useful for "I changed my screen name, push it now"
    // flows that shouldn't wait for the heartbeat.
    announce(target: undefined) {
      return announce(target);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const t of retryTimers) clearTimeout(t);
      retryTimers.clear();
    },
  };
}
