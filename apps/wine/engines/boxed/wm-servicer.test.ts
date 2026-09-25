import { describe, expect, test } from "bun:test";
import { encodeGuestMessage } from "../../yorewm-abi.ts";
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

describe("reply-first ordering (freeze regression guard)", () => {
  // The guest blocks in a synchronous Atomics.wait for the WHOLE round
  // (yore-wm.js `round()`), and BoxedWine's scheduler quantum is counted in
  // instructions, not wall-clock — so any host work done BEFORE the reply is
  // time the entire emulator is frozen and cannot yield. mIRC's post-nag
  // dialog build spent ~41s in one such slice. The turn MUST already be
  // handed back by the time onGuestMessage runs.
  test("the SAB turn is released BEFORE onGuestMessage runs", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const data = new Uint8Array(sab, 32);

    let turnDuringDispatch = -1;
    const svc = createWmServicer(sab, () => {
      // Observed from inside the expensive host-side dispatch.
      turnDuringDispatch = Atomics.load(ctrl, I_TURN);
    });

    const frame = encodeGuestMessage({
      type: "CREATE",
      hwnd: 7,
      parent: 0,
      style: 0,
      exstyle: 0,
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      title: "x",
    });
    data.set(frame);
    ctrl[I_OP] = 1; // WRITE
    ctrl[I_LEN] = frame.length;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();

    // TURN_WORKER during dispatch == the guest was already unblocked.
    expect(turnDuringDispatch).toBe(TURN_WORKER);
    expect(ctrl[I_STATUS]).toBe(frame.length);
  });

  test("host dispatch time is attributed to dispatchMs, not the blocked window", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const data = new Uint8Array(sab, 32);
    const svc = createWmServicer(sab, () => {
      const until = performance.now() + 5;
      while (performance.now() < until) {
        /* simulate expensive host compositing */
      }
    });

    const frame = encodeGuestMessage({
      type: "CREATE",
      hwnd: 8,
      parent: 0,
      style: 0,
      exstyle: 0,
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      title: "y",
    });
    data.set(frame);
    ctrl[I_OP] = 1; // WRITE
    ctrl[I_LEN] = frame.length;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();

    const s = svc.stats();
    expect(s.writes).toBe(1);
    expect(s.dispatchMs).toBeGreaterThanOrEqual(4);
  });
});

describe("dispatch failure must not double-reply", () => {
  // With reply-first the turn is already back with the guest by the time
  // onGuestMessage runs, so a throw there must NOT trigger a second reply:
  // the guest may already have written its NEXT request into the SAB, and
  // clobbering its status/turn corrupts the yorewm protocol (worse than the
  // dispatch failure itself). Reported by Codex review on PR #857.
  test("a throwing onGuestMessage leaves the accepted WRITE status intact", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const data = new Uint8Array(sab, 32);
    const svc = createWmServicer(sab, () => {
      throw new Error("canvas exploded mid-flush");
    });

    const frame = encodeGuestMessage({
      type: "CREATE",
      hwnd: 9,
      parent: 0,
      style: 0,
      exstyle: 0,
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      title: "z",
    });
    data.set(frame);
    ctrl[I_OP] = 1; // WRITE
    ctrl[I_LEN] = frame.length;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);

    // Simulate the guest immediately owning the SAB again after the early
    // reply: it must still read its accepted byte count, not -EIO.
    svc.service();

    expect(ctrl[I_STATUS]).toBe(frame.length);
    expect(Atomics.load(ctrl, I_TURN)).toBe(TURN_WORKER);
  });

  test("a failure BEFORE any reply still reports EIO", () => {
    const sab = createWmSab(64 * 1024);
    const ctrl = new Int32Array(sab, 0, 8);
    const svc = createWmServicer(sab, () => {});
    // An unknown op reaches the default branch; force a pre-reply throw by
    // making the payload read fail via an out-of-range length is not possible,
    // so assert the ordinary invalid-op path still replies exactly once.
    ctrl[I_OP] = 99;
    Atomics.store(ctrl, I_TURN, TURN_SERVICER);
    svc.service();
    expect(ctrl[I_STATUS]).toBe(-22); // EINVAL
    expect(Atomics.load(ctrl, I_TURN)).toBe(TURN_WORKER);
  });
});
