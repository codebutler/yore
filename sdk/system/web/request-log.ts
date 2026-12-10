// In-memory request log for the net-web host. Host.serve() pushes an entry
// per request; the YoreNet panel's Web Site tab subscribes for live updates
// and reads the current buffer when it opens. Ring buffer (cap MAX), oldest dropped on
// overflow — this is observability, not durable storage. Cleared on tab
// reload (the process restarts).
//
// Entry shape: { time, peer, kind, path, ok, error, ms }
//   time:  ms since epoch (Date.now())
//   peer:  Trystero peer id ("self" for loopback)
//   kind:  KIND_INFO | KIND_GET | KIND_POST (string, see protocol.js)
//   path:  request path (string, empty for INFO)
//   ok:    response ok flag
//   error: error code if !ok ("ENOENT", "EDISABLED", …)
//   ms:    server-side render time, rounded ms

import { webRequestLogWorkerTransport } from "./internal/transport.ts";

export type RequestEntry = {
  time: number;
  peer: string;
  kind: string;
  path: string;
  ok: boolean;
  error?: string;
  ms: number;
};

const MAX = 200;

/** @type {Array<{time:number, peer:string, kind:string, path:string, ok:boolean, error?:string, ms:number}>} */
const log: Array<{
  time: number;
  peer: string;
  kind: string;
  path: string;
  ok: boolean;
  error?: string;
  ms: number;
}> = [];
const subscribers = new Set<(entry: RequestEntry | null) => void>();
// Lifetime counters live alongside the ring buffer so the YoreNet panel's
// Web Site tab can show total served / unique peers even after the log fills past MAX. They
// reset only on page reload.
let totalCount = 0;
let lastEntry: RequestEntry | null = null;
/** @type {Set<string>} */
const peersSeen: Set<string> = new Set();

export function logRequest(entry: RequestEntry) {
  totalCount++;
  lastEntry = entry;
  // "self" is the in-process loopback (your own machine fetching its own
  // yore://<pubkey>/ for a preview). Not a peer — exclude from the unique
  // peers tally so a fresh-boot solo session doesn't read "1 peer".
  if (entry.peer && entry.peer !== "self") peersSeen.add(entry.peer);
  log.push(entry);
  if (log.length > MAX) log.shift();
  for (const fn of subscribers) {
    try {
      fn(entry);
    } catch (e) {
      console.warn("[net-web/request-log] subscriber threw:", e);
    }
  }
}

// Returns a shallow copy (so callers can sort / filter without mutating us).
export function getLog() {
  const remote = webRequestLogWorkerTransport();
  if (remote) return remote.getLog();
  return log.slice();
}

// Lifetime stats — total requests served since boot, the most recent entry
// (null if none yet), and the set of distinct peers ever seen. The log
// buffer may have dropped older entries; these counters don't.
export function getStats() {
  const remote = webRequestLogWorkerTransport();
  if (remote) return remote.getStats();
  return { total: totalCount, last: lastEntry, peerCount: peersSeen.size };
}

export function clearLog() {
  const remote = webRequestLogWorkerTransport();
  if (remote) {
    remote.clearLog();
    return;
  }
  log.length = 0;
  totalCount = 0;
  lastEntry = null;
  peersSeen.clear();
  for (const fn of subscribers) {
    try {
      fn(null);
    } catch (e) {
      console.warn("[net-web/request-log] subscriber threw:", e);
    }
  }
}

// fn is called with the entry on each new request, and with null after a
// clearLog(). Returns an unsubscribe function.
export function subscribe(fn: (entry: RequestEntry | null) => void) {
  const remote = webRequestLogWorkerTransport();
  if (remote) return remote.subscribe(fn);
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}
