#!/usr/bin/env bun
/** Disposable loopback UDP proxy for real WebRTC/TURN impairment tests.
 * Each client endpoint gets its own upstream socket so a TURN server still
 * sees distinct allocations. Control is bound to loopback and never used by
 * the product. The loopback coturn instance must use --allow-loopback-peers
 * so its relay allocations can exchange packets. Example:
 *
 *   bun scripts/e2e/udp-fault-proxy.ts 34790 34789 48766
 *   curl -X POST http://127.0.0.1:48766/_test/config \
 *     -H 'content-type: application/json' \
 *     -d '{"delayMs":150,"lossPercent":8,"bytesPerSecond":250000}'
 * Set dropDownAboveBytes to 600 after a multipart frame's first part to
 * withhold its remaining data while small ICE and heartbeat packets pass.
 */

import dgram from "node:dgram";

const [listenPort, targetPort, controlPort] = [34790, 34789, 48766].map((fallback, index) => {
  const value = Number(process.argv[index + 2] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > 65535)
    throw new Error(
      "Usage: bun scripts/e2e/udp-fault-proxy.ts [listenPort targetPort controlPort]",
    );
  return value;
}) as [number, number, number];

interface Faults {
  delayMs: number;
  lossPercent: number;
  bytesPerSecond: number;
  blackhole: boolean;
  /** Withhold frame-sized server-to-client datagrams while small ICE/liveness traffic passes. */
  dropDownAboveBytes: number;
}

const faults: Faults = {
  delayMs: 0,
  lossPercent: 0,
  bytesPerSecond: 0,
  blackhole: false,
  dropDownAboveBytes: 0,
};
const counters = {
  upPackets: 0,
  downPackets: 0,
  upBytes: 0,
  downBytes: 0,
  droppedUp: 0,
  droppedDown: 0,
  queuedBytes: 0,
  peakQueuedBytes: 0,
};
const MAX_QUEUED_BYTES = 8 * 1024 * 1024;
let nextUp = 0;
let nextDown = 0;
let randomState = 1;
const peers = new Map<string, dgram.Socket>();
const front = dgram.createSocket("udp4");

function dropped(): boolean {
  if (faults.blackhole) return true;
  randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
  return (randomState / 0x100000000) * 100 < faults.lossPercent;
}

function forward(up: boolean, bytes: Buffer, send: () => void): void {
  const dropKey = up ? "droppedUp" : "droppedDown";
  if (
    dropped() ||
    (!up && faults.dropDownAboveBytes > 0 && bytes.length >= faults.dropDownAboveBytes) ||
    counters.queuedBytes + bytes.length > MAX_QUEUED_BYTES
  ) {
    counters[dropKey]++;
    return;
  }
  const now = performance.now();
  const next = up ? nextUp : nextDown;
  const sendAt = Math.max(now + faults.delayMs, next);
  const serialMs = faults.bytesPerSecond > 0 ? (bytes.length * 1000) / faults.bytesPerSecond : 0;
  if (up) nextUp = sendAt + serialMs;
  else nextDown = sendAt + serialMs;
  counters.queuedBytes += bytes.length;
  counters.peakQueuedBytes = Math.max(counters.peakQueuedBytes, counters.queuedBytes);
  setTimeout(
    () => {
      counters.queuedBytes -= bytes.length;
      if (
        faults.blackhole ||
        (!up && faults.dropDownAboveBytes > 0 && bytes.length >= faults.dropDownAboveBytes)
      ) {
        counters[dropKey]++;
        return;
      }
      send();
      if (up) {
        counters.upPackets++;
        counters.upBytes += bytes.length;
      } else {
        counters.downPackets++;
        counters.downBytes += bytes.length;
      }
    },
    Math.max(0, sendAt - now),
  );
}

front.on("message", (bytes, client) => {
  if (client.address !== "127.0.0.1") return;
  const key = `${client.address}:${String(client.port)}`;
  let upstream = peers.get(key);
  if (!upstream) {
    upstream = dgram.createSocket("udp4");
    peers.set(key, upstream);
    upstream.on("message", (reply) => {
      forward(false, reply, () => {
        front.send(reply, client.port, client.address);
      });
    });
    upstream.on("error", (error) => {
      console.warn(`UDP upstream ${key}:`, error);
    });
  }
  const socket = upstream;
  forward(true, bytes, () => {
    socket.send(bytes, targetPort, "127.0.0.1");
  });
});
front.on("error", (error) => {
  console.error("UDP listener:", error);
});

await new Promise<void>((resolve) => front.bind(listenPort, "127.0.0.1", resolve));
const control = Bun.serve({
  hostname: "127.0.0.1",
  port: controlPort,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/_test/stats") return Response.json({ faults, clients: peers.size, ...counters });
    if (request.method !== "POST" || path !== "/_test/config")
      return new Response("Not found", { status: 404 });
    let value: unknown;
    try {
      value = await request.json();
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      return new Response("Expected an object", { status: 400 });
    const next = { ...faults, ...value } as Faults;
    if (
      !Number.isFinite(next.delayMs) ||
      next.delayMs < 0 ||
      next.delayMs > 5000 ||
      !Number.isFinite(next.lossPercent) ||
      next.lossPercent < 0 ||
      next.lossPercent > 100 ||
      !Number.isFinite(next.bytesPerSecond) ||
      next.bytesPerSecond < 0 ||
      next.bytesPerSecond > 1_000_000_000 ||
      typeof next.blackhole !== "boolean" ||
      !Number.isSafeInteger(next.dropDownAboveBytes) ||
      next.dropDownAboveBytes < 0 ||
      next.dropDownAboveBytes > 65535
    )
      return new Response("Invalid fault configuration", { status: 400 });
    Object.assign(faults, next);
    if (faults.bytesPerSecond === 0) nextUp = nextDown = 0;
    return Response.json({ faults });
  },
});

const close = () => {
  void control.stop();
  front.close();
  for (const socket of peers.values()) socket.close();
  peers.clear();
};
process.once("SIGINT", close);
process.once("SIGTERM", close);
console.log(`UDP fault proxy 127.0.0.1:${String(listenPort)} → 127.0.0.1:${String(targetPort)}`);
console.log(`Control: http://127.0.0.1:${String(controlPort)}/_test/stats`);
