// mactcp-servicer.ts — the browser-main half of Executor's MacTCP `.IPP`
// networking veneer (issue #711). It is the SECOND consumer of the shared
// "Yore host-socket" seam (sdk/system/vnet/internal, `hostConnect`/`HostSocket`) — Wine's
// winsock was the first (#703). Executor apps are treated as Yore apps:
// their sockets originate from Yore's own network identity (the gateway,
// 10.0.2.1) and route through the ONE lwIP stack — no per-runtime DHCP
// lease or virtual NIC.
//
// Shape: this is deliberately the SAME machinery the terminal's curl/wget net
// bridge uses. The guest-side C driver (codebutler/executor mactcp_bridge.cpp)
// translates each MacTCP csCode (TCPActiveOpen/TCPSend/TCPRcv/…) into the
// futex SOCK_* / RESOLVE / LOCAL_ADDR ops (sdk/system/kernel/futex.ts), and here we
// drain them and drive the net bridge (sdk/system/kernel/internal/wasi/net-bridge.ts) over the
// vnet NetBackend (sdk/system/kernel/internal/wasi/net-backend.ts). Nothing MacTCP-specific lives
// on the browser side — the csCode → socket-op mapping is all C-side; this side
// is a generic socket servicer keyed by the driver's StreamPtr (an fd).
//
// Wake protocol mirrors mac-volume-servicer.ts (the /mac sync-VFS servicer,
// #660 Strategy B): the guest client stores TURN_SERVICER + notifies, then
// blocks in memory.atomic.wait32; here we park on waitAsync(ctrl, I_TURN,
// TURN_WORKER), service() one request against the net bridge, write the
// response, flip the turn back, notify the guest awake, and re-arm. The ring is
// carved out of the guest's shared wasm heap at `_yore_mactcp_ring()`, exactly
// like the /mac ring — a separate ring so a blocking TCPRcv parked on the net
// futex can't stall a /mac file call and vice-versa.
//
// DOM-free (SAB + Atomics + the injected NetBackend only): registered in
// tsconfig.nodom.json.

import { createServicer, I_TURN, TURN_WORKER } from "../../sdk/system/kernel/futex.ts";
import {
  createNetBridge,
  type NetBackend,
  type NetBridge,
} from "../../sdk/system/kernel/internal/wasi/net-bridge.ts";

/** Minimal Atomics.waitAsync typing (lib.dom doesn't declare it everywhere).
 *  Returns a synchronous "not-equal" or an async Promise resolving on notify. */
type WaitAsync = (
  typedArray: Int32Array,
  index: number,
  value: number,
) =>
  | { async: false; value: "not-equal" | "timed-out" }
  | { async: true; value: Promise<"ok" | "timed-out"> };

/** A futex ring carved out of a larger SharedArrayBuffer — Executor maps the
 *  guest's whole `wasmMemory` here with the fixed byte range at
 *  `_yore_mactcp_ring()`, so both the emulator pthread's driver and this servicer
 *  read/write the same shared bytes. Same shape as the /mac RingRegion. */
export interface MacTcpRingRegion {
  buffer: SharedArrayBuffer;
  byteOffset: number;
  byteLength: number;
}

export interface MacTcpServicer {
  /** Service exactly one pending request (a MacTCP csCode → socket op). Exposed
   *  for tests and for a runtime without waitAsync that pumps it manually. */
  serviceOnce(): Promise<void>;
  /** Stop the drain loop, close every live stream, and wake any parked waiter so
   *  teardown (terminateAllThreads) never leaves the loop or guest pthread parked. */
  stop(): void;
}

export interface MacTcpServicerOptions {
  /** Map an existing shared ring (the guest wasm heap) — required in production.
   *  Tests pass a standalone SharedArrayBuffer + byteOffset 0. */
  ring: MacTcpRingRegion;
  /** Start the internal waitAsync drain loop (default true). Pass false to drive
   *  serviceOnce() yourself — tests do this to run without waitAsync. */
  autoDrain?: boolean;
  /** Injected for tests; production passes the shared vnet net bridge. */
  bridge?: NetBridge;
}

// The net servicer never touches a VFS, but createServicer requires a vfs-shaped
// backing (it dispatches file ops too). These throw — a MacTCP ring only ever
// carries SOCK_* / RESOLVE / LOCAL_ADDR, never a file op.
const NO_VFS = {
  stat: () => Promise.reject(new Error("mactcp: no vfs")),
  list: () => Promise.reject(new Error("mactcp: no vfs")),
  read: () => Promise.reject(new Error("mactcp: no vfs")),
  write: () => Promise.reject(new Error("mactcp: no vfs")),
  truncate: () => Promise.reject(new Error("mactcp: no vfs")),
  mkdir: () => Promise.reject(new Error("mactcp: no vfs")),
  remove: () => Promise.reject(new Error("mactcp: no vfs")),
};

/**
 * Build the MacTCP servicer over a NetBackend (production: the shared vnet
 * provider). The C driver drives it; every socket it opens goes out
 * `backend.connect` → vnet.hostConnect, so lwIP routes it (LAN destination
 * across the bridge, off-LAN out wan0 to the Wisp uplink) — the same stack,
 * uplink, and consent the rest of the desktop uses.
 */
export function createMacTcpServicer(
  backend: NetBackend,
  opts: MacTcpServicerOptions,
): MacTcpServicer {
  const bridge = opts.bridge ?? createNetBridge(backend);
  const { buffer, byteOffset, byteLength } = opts.ring;
  const ctrl = new Int32Array(buffer, byteOffset, 9); // HEADER_SLOTS

  const servicer = createServicer(buffer, NO_VFS, {
    net: bridge,
    byteOffset,
    byteLength,
  });

  let stopped = false;
  const readStopped = () => stopped;
  const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;

  async function drain(): Promise<void> {
    if (!waitAsync) return; // no waitAsync: caller pumps serviceOnce() instead
    while (!stopped) {
      const w = waitAsync(ctrl, I_TURN, TURN_WORKER);
      if (w.async) {
        const r = await w.value;
        if (r === "timed-out") continue;
      }
      if (readStopped()) break;
      try {
        await servicer.service();
      } catch (e) {
        console.warn("[executor] mactcp servicer error:", e);
      }
    }
  }

  if (opts.autoDrain !== false) void drain();

  return {
    serviceOnce: () => servicer.service(),
    stop() {
      stopped = true;
      bridge.closeAll();
      try {
        Atomics.notify(ctrl, I_TURN);
      } catch {
        /* a non-shared buffer (some test paths) can't be notified — fine */
      }
    },
  };
}
