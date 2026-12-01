import { test, expect } from "bun:test";
import { pageNetStreams, workerNetDevice } from "./net-bridge.ts";

test("guest and page exchange frames and drop both directions while down", async () => {
  const { port1, port2 } = new MessageChannel();
  try {
    const dev = workerNetDevice(port1, new Uint8Array(6));
    expect(dev.offload).toBe(false);
    const page = pageNetStreams(port2);
    const reader = page.readable.getReader();
    const writer = page.writable.getWriter();
    const received: number[] = [];
    dev.attach({
      receiveFrame(frame) {
        received.push(frame[0]);
        dev.send(frame);
      },
    });
    await writer.write(Uint8Array.of(1));
    expect((await reader.read()).value).toEqual(Uint8Array.of(1));
    page.setLinkUp(false);
    // FIFO marker confirms the worker processed link-down before guest TX.
    const down = new Promise<void>((resolve) => {
      port1.addEventListener("message", resolve.bind(null, undefined), { once: true });
    });
    await down;
    dev.send(Uint8Array.of(2));
    await writer.write(Uint8Array.of(3));
    page.setLinkUp(true);
    await writer.write(Uint8Array.of(4));
    expect((await reader.read()).value).toEqual(Uint8Array.of(4));
    expect(received).toEqual([1, 4]);
  } finally {
    port1.close();
    port2.close();
  }
});
