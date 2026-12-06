// The AppleTalk station worker: owns the AfterTalk module instance and its
// run loop (./station.ts), so AppleTalk, AFP parsing and file transfer never
// run on the page's thread (.claude/rules/workers.md). The page's thin client
// is ./client.ts; the protocol is ./protocol.ts.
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

let pump: StationPump | null = null;
let trace = false;
/** Messages that arrive while the module is still loading. */
const early: ToStation[] = [];
let opening = false;

function send(message: FromStation, transfer: ArrayBuffer[] = []): void {
  scope.postMessage(message, transfer);
}

async function open(mac: readonly number[], logLevel: number): Promise<void> {
  const inbox = createInbox();
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (frame) => inbox.frames.push(frame),
    event: (record) => inbox.events.push(record),
    volumeCall: (record) => inbox.volumeCalls.push(record),
    log: (level, text) => {
      send({ t: "log", level, text });
    },
  });
  const station = new StationPump(wasm, inbox, {
    frame(frame) {
      const bytes = ownBuffer(frame);
      send({ t: "frame", bytes }, [bytes]);
    },
    volumeCall(call) {
      const record = ownBuffer(encodeRecord(call));
      send({ t: "volumeCall", record }, [record]);
    },
    turn(stats) {
      if (trace) send({ t: "turn", ...stats });
    },
    problem(text) {
      send({ t: "log", level: 3, text });
    },
    // The Neighbors source's AFP sessions (neighbors-source.ts).
    sessionLost(handle, reason) {
      send({ t: "clientLost", handle, reason });
    },
    serverSessionOpened(session) {
      send({ t: "sessionOpened", session });
    },
    serverSessionClosed(id, reason) {
      send({ t: "sessionClosed", id, reason });
    },
    clientAttention(handle, code, minutes, flags) {
      send({ t: "clientAttention", handle, code, minutes, flags });
    },
  });
  station.open(Uint8Array.from(mac), logLevel);
  pump = station;
}

function handle(message: ToStation): void {
  if (message.t === "debug") {
    trace = message.on;
    return;
  }
  if (message.t === "open") {
    if (opening || pump) return;
    opening = true;
    open(message.mac, message.logLevel).then(
      () => {
        opening = false;
        send({ t: "ready" });
        for (const queued of early.splice(0)) handle(queued);
      },
      (error: unknown) => {
        opening = false;
        send({ t: "failed", message: error instanceof Error ? error.message : String(error) });
      },
    );
    return;
  }
  if (!pump) {
    early.push(message);
    return;
  }
  switch (message.t) {
    case "frame":
      pump.receiveFrame(new Uint8Array(message.bytes));
      return;
    case "volumeReply":
      pump.volumeReply(new Uint8Array(message.record));
      return;
    case "request": {
      const rid = message.rid;
      void pump.request(message.op, new Uint8Array(message.payload)).then(
        (response) => {
          const payload = ownBuffer(response.payload);
          send({ t: "response", rid, status: response.status, payload }, [payload]);
        },
        () => {
          send({ t: "response", rid, status: -3, payload: new ArrayBuffer(0) });
        },
      );
      return;
    }
  }
}

scope.onMessage(handle);
