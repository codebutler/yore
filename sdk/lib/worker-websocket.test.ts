import { expect, test } from "bun:test";
import { serveWorkerWebSockets, type WorkerSocket } from "./worker-websocket.ts";
import { installWorkerWebSockets } from "../platform/vendors/worker-websocket-client.ts";

class LoopbackSocket extends EventTarget implements WorkerSocket {
  binaryType: BinaryType = "blob";
  protocol = "doom-v1";
  extensions = "";
  readonly sent: Array<string | ArrayBuffer | ArrayBufferView | Blob> = [];
  closedWith: { code?: number; reason?: string } | null = null;
  open(): void {
    this.dispatchEvent(new Event("open"));
  }
  deliver(data: string | ArrayBuffer): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    this.sent.push(data as string | ArrayBuffer | ArrayBufferView | Blob);
  }
  close(code?: number, reason?: string): void {
    if (this.closedWith) return;
    this.closedWith = { code, reason };
    this.dispatchEvent(
      Object.assign(new Event("close"), {
        code: code ?? 1000,
        reason: reason ?? "",
        wasClean: true,
      }),
    );
  }
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

test("worker socket bridge copies SharedArrayBuffer views and preserves binary envelopes", async () => {
  const previous = globalThis.WebSocket;
  const channel = new MessageChannel();
  const opened: {
    url: string;
    protocols: string | string[] | undefined;
    socket: LoopbackSocket;
  }[] = [];
  const stop = serveWorkerWebSockets(channel.port1, (url, protocols) => {
    const socket = new LoopbackSocket();
    opened.push({ url, protocols, socket });
    queueMicrotask(() => {
      socket.open();
    });
    return socket;
  });
  try {
    installWorkerWebSockets(channel.port2);
    const ws = new WebSocket("ws://router/", ["doom-v1"]);
    ws.binaryType = "arraybuffer";
    const openEvent = new Promise<void>((resolve) => {
      ws.onopen = () => {
        resolve();
      };
    });
    await openEvent;
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(ws.protocol).toBe("doom-v1");
    expect(opened[0]?.url).toBe("ws://router/");

    // Emscripten sends a view over SharedArrayBuffer wasm memory and immediately
    // reuses it on the next tic; the bridge must snapshot bytes at send().
    const heap = new SharedArrayBuffer(16);
    const view = new Uint8Array(heap, 4, 8);
    view.set([1, 0, 0, 0, 2, 0, 0, 0]);
    ws.send(view);
    view.fill(0xff);
    await nextTick();

    const outbound = opened[0]?.socket.sent[0];
    expect(outbound instanceof ArrayBuffer).toBe(true);
    expect([...new Uint8Array(outbound as ArrayBuffer)]).toEqual([1, 0, 0, 0, 2, 0, 0, 0]);

    const inbound = new Promise<ArrayBuffer>((resolve) => {
      ws.onmessage = (event: MessageEvent<unknown>) => {
        resolve(event.data as ArrayBuffer);
      };
    });
    opened[0]?.socket.deliver(new Uint8Array([2, 0, 0, 0, 0xaa, 0xbb]).buffer);
    expect([...new Uint8Array(await inbound)]).toEqual([2, 0, 0, 0, 0xaa, 0xbb]);

    const closed = new Promise<{ code: number; reason: string; wasClean: boolean }>((resolve) => {
      ws.onclose = (event) => {
        resolve({ code: event.code, reason: event.reason, wasClean: event.wasClean });
      };
    });
    ws.close(1000, "done");
    expect(await closed).toEqual({ code: 1000, reason: "done", wasClean: true });
    expect(opened[0]?.socket.closedWith).toEqual({ code: 1000, reason: "done" });
  } finally {
    stop();
    channel.port2.close();
    globalThis.WebSocket = previous;
  }
});

test("worker socket bridge translates factory refusal into error and abnormal close", async () => {
  const previous = globalThis.WebSocket;
  const channel = new MessageChannel();
  const stop = serveWorkerWebSockets(channel.port1, (url) => {
    throw new Error(`Disallowed socket ${url}`);
  });
  try {
    installWorkerWebSockets(channel.port2);
    const events: string[] = [];
    const closed = new Promise<{ code: number; reason: string; wasClean: boolean }>((resolve) => {
      const ws = new WebSocket("wss://blocked.invalid/");
      ws.onerror = () => {
        events.push("error");
      };
      ws.onclose = (event) => {
        events.push("close");
        resolve({ code: event.code, reason: event.reason, wasClean: event.wasClean });
      };
    });
    expect(await closed).toEqual({ code: 1006, reason: "", wasClean: false });
    expect(events).toEqual(["error", "close"]);
  } finally {
    stop();
    channel.port2.close();
    globalThis.WebSocket = previous;
  }
});

test("stopping the host socket bridge closes every live socket", async () => {
  const previous = globalThis.WebSocket;
  const channel = new MessageChannel();
  const created: LoopbackSocket[] = [];
  const stop = serveWorkerWebSockets(channel.port1, () => {
    const socket = new LoopbackSocket();
    created.push(socket);
    queueMicrotask(() => {
      socket.open();
    });
    return socket;
  });
  try {
    installWorkerWebSockets(channel.port2);
    const ws = new WebSocket("ws://router/");
    await new Promise<void>((resolve) => {
      ws.onopen = () => {
        resolve();
      };
    });
    stop();
    expect(created[0]?.closedWith).not.toBeNull();
  } finally {
    channel.port2.close();
    globalThis.WebSocket = previous;
  }
});
