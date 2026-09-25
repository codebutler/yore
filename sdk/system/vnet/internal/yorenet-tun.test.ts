import { afterEach, describe, expect, test } from "bun:test";
import {
  attachYoreNetTun,
  injectYoreNetPacket,
  resetYoreNetTunForTests,
  setYoreNetOutbound,
} from "./yorenet-tun.ts";

afterEach(resetYoreNetTunForTests);

describe("YoreNet TUN", () => {
  test("drains offline output and forwards only while a transport is attached", async () => {
    let output!: ReadableStreamDefaultController<Uint8Array>;
    const inbound: Uint8Array[] = [];
    attachYoreNetTun({
      readable: new ReadableStream({ start: (controller) => (output = controller) }),
      writable: new WritableStream({ write: (packet) => void inbound.push(packet) }),
    });

    output.enqueue(Uint8Array.of(1));
    await Promise.resolve();
    const sent: Uint8Array[] = [];
    setYoreNetOutbound((packet) => void sent.push(packet));
    output.enqueue(Uint8Array.of(2));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sent).toEqual([Uint8Array.of(2)]);
    expect(await injectYoreNetPacket(Uint8Array.of(3))).toBe(true);
    expect(inbound).toEqual([Uint8Array.of(3)]);
  });
});
