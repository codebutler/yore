// Public lobby chat for Wire. Separate from Buzz (per design): one
// shared text channel for everyone currently in the yore-wire room.
// In-memory scrollback only, capped at 500 lines, not persisted.

const SCROLLBACK_CAP = 500;

export type ScrollbackEntry = {
  fromPubkey: string;
  screenName: string;
  body: string;
  ts: number;
  kind: string;
  peerId?: string;
};
type ScrollbackListener = (scrollback: ScrollbackEntry[]) => void;

const scrollback: ScrollbackEntry[] = []; // [{ fromPubkey, screenName, body, ts, kind }]
const subs = new Set<ScrollbackListener>();

export function getScrollback() {
  return scrollback;
}

export function subscribe(fn: ScrollbackListener) {
  subs.add(fn);
  fn(scrollback);
  return () => subs.delete(fn);
}

function notify() {
  for (const fn of subs)
    try {
      fn(scrollback);
    } catch (e) {
      console.warn("[wire/lobby]", e);
    }
}

export function handleIncoming(
  payload:
    | { body: unknown; fromPubkey: string; screenName?: string; ts?: number }
    | null
    | undefined,
  peerId: string,
) {
  if (!payload || typeof payload.body !== "string") return;
  const body = payload.body.slice(0, 1000);
  scrollback.push({
    fromPubkey: payload.fromPubkey,
    screenName: payload.screenName || "anon",
    body,
    ts: payload.ts || Date.now(),
    kind: "message",
    peerId,
  });
  while (scrollback.length > SCROLLBACK_CAP) scrollback.shift();
  notify();
}

export function appendLocal(body: string) {
  // Used to echo our own outgoing message into the local scrollback
  // without waiting for the network to round-trip it back. Trystero
  // doesn't echo sends to the sender.
  scrollback.push({
    fromPubkey: "self",
    screenName: "me",
    body: body.slice(0, 1000),
    ts: Date.now(),
    kind: "self",
  });
  while (scrollback.length > SCROLLBACK_CAP) scrollback.shift();
  notify();
}

export function reset() {
  scrollback.length = 0;
  notify();
}
