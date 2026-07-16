import { describe, expect, test } from "bun:test";
import { createDiskWatchdog } from "./qemu-disk-watchdog.js";

describe("createDiskWatchdog", () => {
  test("no stall while nothing is outstanding", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    expect(w.poll(0)).toBeNull();
    expect(w.poll(10_000)).toBeNull();
    expect(w.isStalled()).toBe(false);
  });

  test("a fetch that completes in time never stalls", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    w.onDiskFetch({ phase: "start", url: "/p/0-262144.img", at: 0 });
    expect(w.poll(500)).toBeNull(); // still in flight, under threshold
    w.onDiskFetch({ phase: "ok", url: "/p/0-262144.img", at: 600 });
    expect(w.poll(5000)).toBeNull(); // cleared — no longer outstanding
    expect(w.isStalled()).toBe(false);
  });

  test("an outstanding fetch older than stallMs fires once, naming the URL", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    w.onDiskFetch({ phase: "start", url: "/win2k/535035904-535298048.img", at: 100 });
    expect(w.poll(900)).toBeNull(); // age 800 < 1000
    const hit = w.poll(1200); // age 1100 >= 1000
    expect(hit).toEqual({ url: "/win2k/535035904-535298048.img", ageMs: 1100 });
    // Latched: doesn't re-fire on subsequent polls.
    expect(w.poll(5000)).toBeNull();
    expect(w.isStalled()).toBe(true);
  });

  test("recover() clears the latch and lets a later stall fire again", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    w.onDiskFetch({ phase: "start", url: "/p/a.img", at: 0 });
    expect(w.poll(1500)).not.toBeNull();
    expect(w.recover()).toBe(true);
    expect(w.isStalled()).toBe(false);
    expect(w.recover()).toBe(false); // idempotent when not stalled

    // A fresh stuck fetch fires again.
    w.onDiskFetch({ phase: "start", url: "/p/b.img", at: 2000 });
    expect(w.poll(3200)).toEqual({ url: "/p/b.img", ageMs: 1200 });
  });

  test("an error close clears the outstanding fetch (timeout path, no stall)", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    w.onDiskFetch({ phase: "start", url: "/p/a.img", at: 0 });
    // The per-fetch timeout aborts and reports error BEFORE the watchdog's
    // (larger) stallMs — so the watchdog must never trip.
    w.onDiskFetch({ phase: "error", url: "/p/a.img", at: 800 });
    expect(w.poll(2000)).toBeNull();
    expect(w.isStalled()).toBe(false);
  });

  test("retry keeps the fetch outstanding and can still stall", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    w.onDiskFetch({ phase: "start", url: "/p/a.img", at: 0 });
    w.onDiskFetch({ phase: "retry", url: "/p/a.img", at: 400 });
    // Age measured from the RETRY (freshest attempt): 400 -> 1500 = 1100.
    expect(w.poll(1300)).toBeNull(); // age 900
    expect(w.poll(1500)).toEqual({ url: "/p/a.img", ageMs: 1100 });
  });

  test("pendingUrl reflects the outstanding fetch before any stall", () => {
    const w = createDiskWatchdog({ stallMs: 1000 });
    expect(w.pendingUrl()).toBeNull();
    w.onDiskFetch({ phase: "start", url: "/p/a.img", at: 0 });
    expect(w.pendingUrl()).toBe("/p/a.img");
    w.onDiskFetch({ phase: "ok", url: "/p/a.img", at: 100 });
    expect(w.pendingUrl()).toBeNull();
  });
});
