import { describe, expect, test } from "bun:test";
import { encodeGuestMessage } from "../../winepc-abi.ts";
import { createWmSab, createWmServicer } from "./wm-servicer.ts";

const I_TURN = 0;
const I_OP = 1;
const I_STATUS = 6;
const I_LEN = 7;
const TURN_SERVICER = 1;
const TURN_WORKER = 0;

describe("createWmServicer", () => {
  test("WRITE decodes CREATE for the host callback", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const data = new Uint8Array(sab, 32);
    const msgs: unknown[] = [];
    const svc = createWmServicer(sab, (m) => msgs.push(m));

    const frame = encodeGuestMessage({
      type: "CREATE",
      hwnd: 0x42,
      parent: 0,
      style: 0,
      exstyle: 0,
      x: 1,
      y: 2,
      w: 100,
      h: 80,
      title: "t",
    });
    data.set(frame);
    ctrl[I_OP] = 1; // WRITE
    ctrl[I_LEN] = frame.length;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(Atomics.load(ctrl, I_TURN)).toBe(TURN_WORKER);
    expect(ctrl[I_STATUS]).toBe(frame.length);
    expect(msgs[0]).toMatchObject({ type: "CREATE", hwnd: 0x42, title: "t" });

    svc.pushHostToGuest(new Uint8Array([1, 2, 3]));
    ctrl[I_OP] = 2; // READ
    ctrl[3] = 16; // maxlen in I_A
    ctrl[4] = 1; // nonblock
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(ctrl[I_STATUS]).toBe(3);
    expect(Array.from(data.subarray(0, 3))).toEqual([1, 2, 3]);
    svc.close();
  });

  test("stats() counts rounds so a guest that never drains is visible", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const svc = createWmServicer(sab, () => {});

    svc.pushHostToGuest(new Uint8Array([9, 9]));
    expect(svc.stats()).toMatchObject({ reads: 0, delivered: 0, queued: 1 });

    // An empty round (nothing queued for the guest yet is the common case).
    ctrl[I_OP] = 2; // READ
    ctrl[3] = 16;
    ctrl[4] = 1;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(svc.stats()).toMatchObject({ reads: 1, delivered: 1, queued: 0 });

    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(svc.stats()).toMatchObject({ reads: 2, readsEmpty: 1, delivered: 1, queued: 0 });

    ctrl[I_OP] = 3; // POLL
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(svc.stats().polls).toBe(1);
    svc.close();
  });

  test("empty blocking READ completes immediately (must not hold SAB turn)", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const svc = createWmServicer(sab, () => {});

    ctrl[I_OP] = 2; // READ
    ctrl[3] = 64;
    ctrl[4] = 0; // blocking — still must reply so WRITE can proceed
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(Atomics.load(ctrl, I_TURN)).toBe(TURN_WORKER);
    expect(ctrl[I_STATUS]).toBe(0);
    svc.close();
  });
});
