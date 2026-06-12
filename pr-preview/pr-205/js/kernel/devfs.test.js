// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { openDev, isDevPath, devName, nullDevice, zeroDevice, fullDevice } from "./devfs.js";

const enc = (s) => new TextEncoder().encode(s);

describe("/dev/null", () => {
  test("reads EOF immediately", async () => {
    const d = nullDevice();
    expect(await d.read()).toBeNull();
  });

  test("discards writes", async () => {
    const d = nullDevice();
    await expect(d.write(enc("anything"))).resolves.toBeUndefined();
  });

  test("readAll is empty", async () => {
    expect((await nullDevice().readAll()).length).toBe(0);
  });

  test("onEnd fires immediately", () => {
    let fired = 0;
    nullDevice().onEnd(() => fired++);
    expect(fired).toBe(1);
  });

  test("async-iterates to nothing", async () => {
    const got = [];
    for await (const c of nullDevice()) got.push(c);
    expect(got).toEqual([]);
  });
});

describe("/dev/zero", () => {
  test("reads a chunk of NUL bytes", async () => {
    const d = zeroDevice(8);
    const chunk = await d.read();
    expect(chunk).toEqual(new Uint8Array(8));
  });

  test("keeps producing until closed", async () => {
    const d = zeroDevice(4);
    expect((await d.read()).length).toBe(4);
    expect((await d.read()).length).toBe(4);
    d.end();
    expect(await d.read()).toBeNull();
  });

  test("async iteration yields zeros (bounded by close)", async () => {
    const d = zeroDevice(2);
    let count = 0;
    for await (const c of d) {
      expect(c).toEqual(new Uint8Array(2));
      if (++count === 3) d.end();
    }
    expect(count).toBe(3);
  });

  test("readAll rejects (infinite)", async () => {
    await expect(zeroDevice().readAll()).rejects.toThrow();
  });
});

describe("/dev/full", () => {
  test("reads zeros", async () => {
    const d = fullDevice(4);
    expect(await d.read()).toEqual(new Uint8Array(4));
  });

  test("writes fail with ENOSPC", async () => {
    await expect(fullDevice().write(enc("x"))).rejects.toThrow(/ENOSPC/);
  });
});

describe("openDev + path helpers", () => {
  test("opens each known device", async () => {
    expect(await openDev("null").read()).toBeNull();
    expect((await openDev("zero").read()).length).toBeGreaterThan(0);
    await expect(openDev("full").write(enc("x"))).rejects.toThrow();
  });

  test("unknown device throws", () => {
    expect(() => openDev("nope")).toThrow(/no such device/);
  });

  test("isDevPath recognises /dev paths", () => {
    expect(isDevPath("/dev/null")).toBe(true);
    expect(isDevPath("/dev")).toBe(true);
    expect(isDevPath("/Home/x")).toBe(false);
    expect(isDevPath(null)).toBe(false);
  });

  test("devName strips the /dev/ prefix", () => {
    expect(devName("/dev/null")).toBe("null");
    expect(devName("/dev/zero")).toBe("zero");
  });
});
