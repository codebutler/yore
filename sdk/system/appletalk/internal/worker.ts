// The AppleTalk station worker: owns the primary AfterTalk station ("main")
// and any secondary peer-proxy stations (YoreNet-neighbors-in-Chooser), so
// AppleTalk, AFP parsing and file transfer never run on the page's thread
// (.claude/rules/workers.md). The page's thin client is ./client.ts; the
// protocol is ./protocol.ts.
//
// All stations inside this worker share the single LAN port through a small
// L2 frame switch: frames from the LAN are delivered to matching stations, and
// frames from any station go to the LAN plus any other local station whose
// MAC (or multicast) matches.
//
// The worker owns no files: a volume call goes to the page as a record and
// comes back as a reply record, so the VFS stays where it is bound.

import { engineWasmHost } from "../../../platform/engine-wasm.ts";
import { bindWasmHost, wasmHost } from "../../../platform/wasm.ts";
import { webWorkerScope } from "../../../platform/web-worker.ts";
import { ownBuffer, type FromStation, type ToStation } from "./protocol.ts";
import { encodeRecord } from "./records.ts";
import { createInbox, StationPump } from "./station.ts";
import { loadAfterTalk } from "./wasm.ts";

bindWasmHost(engineWasmHost);
const scope = webWorkerScope<ToStation, FromStation>();

const MAIN_STATION = "main";

interface WorkerStation {
  readonly id: string;
  readonly mac: Uint8Array;
  readonly pump: StationPump;
}

const stations = new Map<string, WorkerStation>();
const openingPeers = new Set<string>();
let trace = false;
/** Messages that arrive while the primary station is still loading. */
const early: ToStation[] = [];
let openingMain = false;

function send(message: FromStation, transfer: ArrayBuffer[] = []): void {
  scope.postMessage(message, transfer);
}

function sameMac(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length < 6 || b.length < 6) return false;
  for (let i = 0; i < 6; i++) if (a[i] !== b[i]) return false;
  return true;
}

function isGroupMac(frame: Uint8Array): boolean {
  return frame.length >= 6 && ((frame[0] ?? 0) & 1) === 1;
}

function deliverLocal(fromId: string | null, frame: Uint8Array): void {
  const multicast = isGroupMac(frame);
  for (const st of stations.values()) {
    if (st.id === fromId) continue;
    if (multicast || sameMac(frame, st.mac)) st.pump.receiveFrame(frame.slice());
  }
}

async function openStation(
  id: string,
  mac: readonly number[],
  logLevel: number,
): Promise<WorkerStation> {
  const inbox = createInbox();
  const isMain = id === MAIN_STATION;
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (frame) => inbox.frames.push(frame),
    event: (record) => inbox.events.push(record),
    volumeCall: (record) => inbox.volumeCalls.push(record),
    log: (level, text) => {
      send({ t: "log", level, text: isMain ? text : `[${id}] ${text}` });
    },
  });
  const macBytes = Uint8Array.from(mac);
  const pump = new StationPump(wasm, inbox, {
    frame(frame) {
      if (stations.size > 1) deliverLocal(id, frame);
      const bytes = ownBuffer(frame);
      send({ t: "frame", bytes }, [bytes]);
    },
    volumeCall(call) {
      const record = ownBuffer(encodeRecord(call));
      send(isMain ? { t: "volumeCall", record } : { t: "volumeCall", station: id, record }, [
        record,
      ]);
    },
    turn(stats) {
      if (trace && isMain) send({ t: "turn", ...stats });
    },
    problem(text) {
      send({ t: "log", level: 3, text: isMain ? text : `[${id}] ${text}` });
    },
    // Client events belong to the primary station (neighbors-source.ts).
    sessionLost(handle, reason) {
      if (isMain) send({ t: "clientLost", handle, reason });
    },
    serverSessionOpened(session) {
      send(isMain ? { t: "sessionOpened", session } : { t: "sessionOpened", station: id, session });
    },
    serverSessionClosed(sessionId, reason) {
      send(
        isMain
          ? { t: "sessionClosed", id: sessionId, reason }
          : { t: "sessionClosed", station: id, id: sessionId, reason },
      );
    },
    clientAttention(handle, code, minutes, flags) {
      if (isMain) send({ t: "clientAttention", handle, code, minutes, flags });
    },
  });
  pump.open(macBytes, logLevel);
  const entry: WorkerStation = { id, mac: macBytes, pump };
  stations.set(id, entry);
  return entry;
}

function handle(message: ToStation): void {
  if (message.t === "debug") {
    trace = message.on;
    return;
  }
  if (message.t === "open") {
    if (openingMain || stations.has(MAIN_STATION)) return;
    openingMain = true;
    openStation(MAIN_STATION, message.mac, message.logLevel).then(
      () => {
        openingMain = false;
        send({ t: "ready" });
        for (const queued of early.splice(0)) handle(queued);
      },
      (error: unknown) => {
        openingMain = false;
        send({ t: "failed", message: error instanceof Error ? error.message : String(error) });
      },
    );
    return;
  }
  if (!stations.has(MAIN_STATION)) {
    early.push(message);
    return;
  }
  switch (message.t) {
    case "openPeer": {
      const id = message.station;
      if (!id || id === MAIN_STATION || stations.has(id) || openingPeers.has(id)) return;
      openingPeers.add(id);
      openStation(id, message.mac, message.logLevel).then(
        () => {
          openingPeers.delete(id);
          send({ t: "peerReady", station: id });
        },
        (error: unknown) => {
          openingPeers.delete(id);
          send({
            t: "peerFailed",
            station: id,
            message: error instanceof Error ? error.message : String(error),
          });
        },
      );
      return;
    }
    case "closePeer": {
      const st = stations.get(message.station);
      if (!st || st.id === MAIN_STATION) return;
      stations.delete(st.id);
      st.pump.close("peer station closed");
      return;
    }
    case "frame":
      deliverLocal(null, new Uint8Array(message.bytes));
      return;
    case "volumeReply": {
      const st = stations.get(message.station ?? MAIN_STATION);
      st?.pump.volumeReply(new Uint8Array(message.record));
      return;
    }
    case "request": {
      const rid = message.rid;
      const stationId = message.station ?? MAIN_STATION;
      const st = stations.get(stationId);
      if (!st) {
        send({
          t: "response",
          ...(message.station ? { station: message.station } : {}),
          rid,
          status: -3,
          payload: new ArrayBuffer(0),
        });
        return;
      }
      void st.pump.request(message.op, new Uint8Array(message.payload)).then(
        (response) => {
          const payload = ownBuffer(response.payload);
          send(
            {
              t: "response",
              ...(message.station ? { station: message.station } : {}),
              rid,
              status: response.status,
              payload,
            },
            [payload],
          );
        },
        () => {
          send({
            t: "response",
            ...(message.station ? { station: message.station } : {}),
            rid,
            status: -3,
            payload: new ArrayBuffer(0),
          });
        },
      );
      return;
    }
  }
}

scope.onMessage(handle);
