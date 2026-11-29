// net-debug.ts — frame-level tracing of the Linux guest's virtio-net NIC, at the
// exact boundary between the guest engine (h.net) and the vnet bridge. Every
// ethernet frame in each direction is logged with a compact L2/L3/L4
// classification via a `[linux-net]` prefixed line — WHEN tracing is on.
//
// Turning it on (two ways — the kernel is a RESIDENT service that boots ONCE, so
// the wrap is installed unconditionally and logging is gated by a live flag, not
// read-once-at-boot):
//   • persistent: `localStorage["yore.linux.netDebug"] = "1"` (survives reloads).
//   • live, no reboot: call `cbNetDebug()` in the console (or `cbNetDebug(false)`
//     to stop) — flips tracing on an ALREADY-BOOTED kernel instantly.
//
// Why this exists: nix-wasm#82 hit a "the DNS answer never reaches the guest"
// symptom that could NOT be reproduced against the vnet stack in isolation (the
// vnet DNS server demonstrably delivers a correct, txn-id-matched reply to a tap
// client, on a clean stack AND across a re-cycle — see
// sdk/system/vnet/internal/wan/dns-delivery.test.ts + sdk/system/vnet/internal/recycle-delivery.test.ts). That
// isolates the remaining suspect to the guest RX path (the engine's virtio-net
// device or the guest kernel), which those headless stream tests can't exercise.
// This tap makes ONE real run decisive:
//   • TX line for a DNS query but NO matching RX line for its answer → the reply
//     never reaches h.net (a vnet/bridge delivery gap after all).
//   • RX line for the answer but the guest keeps re-querying → the frame reached
//     the guest NIC and the drop is in the engine's virtio-net RX or the guest —
//     outside pc's vnet.
// The wrap is a bare passthrough while tracing is off (one guest NIC, negligible).

import { readLocalStorage } from "../../../platform/storage.ts";

const PREFIX = "[linux-net]";

function readFlag(): boolean {
  return readLocalStorage("yore.linux.netDebug") === "1";
}

// Live-toggleable so a resident (already-booted) kernel can be traced without a
// reload. Initialised from the persistent flag; `cbNetDebug()` flips it.
let logging = readFlag();

try {
  const g = globalThis as { cbNetDebug?: (on?: boolean) => string };
  g.cbNetDebug = (on = true) => {
    logging = on;
    return `${PREFIX} tracing ${on ? "ON" : "off"}`;
  };
} catch {
  /* no global to attach to — the localStorage flag still works */
}

/** A compact one-line classification of an ethernet frame. */
function classify(f: Uint8Array): string {
  if (f.length < 14) return `runt ${String(f.length)}B`;
  const byte = (index: number): number => {
    const value = f[index];
    if (value === undefined)
      throw new RangeError(`Ethernet frame byte ${String(index)} is missing`);
    return value;
  };
  const ethertype = (byte(12) << 8) | byte(13);
  if (ethertype === 0x0806) {
    // ARP: opcode at bytes 20-21 (1 = request, 2 = reply); target IP at 38-41.
    if (f.length < 22) return `ARP runt ${String(f.length)}B`;
    const op = (byte(20) << 8) | byte(21);
    const tip =
      f.length >= 42
        ? `${String(byte(38))}.${String(byte(39))}.${String(byte(40))}.${String(byte(41))}`
        : "?";
    return `ARP ${op === 1 ? "who-has" : op === 2 ? "reply" : "op" + String(op)} ${tip}`;
  }
  if (ethertype !== 0x0800) return `ethertype 0x${ethertype.toString(16)} ${String(f.length)}B`;
  if (f.length < 34) return `IPv4 runt ${String(f.length)}B`;
  const ihl = (byte(14) & 0x0f) * 4;
  const proto = byte(14 + 9);
  const src = `${String(byte(14 + 12))}.${String(byte(14 + 13))}.${String(byte(14 + 14))}.${String(byte(14 + 15))}`;
  const dst = `${String(byte(14 + 16))}.${String(byte(14 + 17))}.${String(byte(14 + 18))}.${String(byte(14 + 19))}`;
  const l4 = 14 + ihl;
  if (proto === 1) return `ICMP ${src} → ${dst}`;
  if (proto === 6 || proto === 17) {
    if (f.length < l4 + 4) return `${proto === 6 ? "TCP" : "UDP"} runt ${String(f.length)}B`;
    const sp = (byte(l4) << 8) | byte(l4 + 1);
    const dp = (byte(l4 + 2) << 8) | byte(l4 + 3);
    const kind = proto === 6 ? "TCP" : "UDP";
    const dns =
      sp === 53 || dp === 53
        ? " DNS"
        : sp === 67 || dp === 67 || sp === 68 || dp === 68
          ? " DHCP"
          : "";
    // dst MAC on the TX side tells us where the guest is routing an off-LAN
    // packet — the wan gateway MAC (52:54:00:cb:00:03) means it's using the
    // uplink default route.
    const dmac = Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");
    return `${kind}${dns} ${src}:${String(sp)} → ${dst}:${String(dp)} ${String(f.length)}B dmac ${dmac}`;
  }
  return `IP proto ${String(proto)} ${src} → ${dst} ${String(f.length)}B`;
}

/** The subset of the guest NIC device this tap forwards. */
interface NetDevice {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  setLinkUp(up: boolean): void;
}

/**
 * Wrap the guest NIC with frame-logging transforms to hand to `vnet.addPort`
 * (TX = guest→bridge on the readable, RX = bridge→guest on the writable). The
 * wrap is ALWAYS installed (a passthrough while tracing is off) so tracing can
 * be flipped on a running kernel via `cbNetDebug()` with no reboot. `setLinkUp`
 * still targets the real device — call it on the original handle, not the
 * wrapper.
 */
export function wrapNetForDebug(net: NetDevice): NetDevice {
  if (logging) {
    console.log(`${PREFIX} tracing ON at NIC attach (cbNetDebug(false) to stop)`);
  } else {
    console.log(`${PREFIX} installed (off) — cbNetDebug() to trace this NIC without a reboot`);
  }
  let tx = 0;
  let rx = 0;
  // Guest → bridge (TX): passthrough that logs each outbound frame when tracing.
  const readable = net.readable.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) {
        if (logging) console.log(`${PREFIX} TX#${String(++tx)} ${classify(chunk)}`);
        ctrl.enqueue(chunk);
      },
    }),
  );
  // Bridge → guest (RX): a writable that logs then forwards to the real NIC.
  const netWriter = net.writable.getWriter();
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      if (logging) console.log(`${PREFIX} RX#${String(++rx)} ${classify(chunk)}`);
      return netWriter.write(chunk);
    },
    close() {
      return netWriter.close();
    },
    abort(reason) {
      return netWriter.abort(reason);
    },
  });
  return {
    readable,
    writable,
    setLinkUp: (up: boolean) => {
      net.setLinkUp(up);
    },
  };
}
