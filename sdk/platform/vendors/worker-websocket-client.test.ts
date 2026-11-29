import { expect, test } from "bun:test";
import { installWorkerWebSockets } from "./worker-websocket-client.ts";
import { required } from "../../std/testing/required.ts";

test("worker socket envelopes validate transport fields and retain opaque message data", () => {
  const previous = globalThis.WebSocket;
  const channel = new MessageChannel();
  try {
    installWorkerWebSockets(channel.port1);
    const socket = new WebSocket("ws://fixture.invalid");
    const handler = required(channel.port1.onmessage, "client installs its port handler");
    const deliver = (data: unknown) => {
      handler.call(channel.port1, new MessageEvent("message", { data }));
    };
    for (const data of [null, 1, { id: "1", type: "open" }, { id: 1, type: "open", protocol: 42 }])
      deliver(data);
    expect(socket.readyState).toBe(WebSocket.CONNECTING);
    deliver({ id: 1, type: "open", protocol: "fixture", extensions: "" });
    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(socket.protocol).toBe("fixture");
    const opaque = { preserved: [1, null, { nested: true }] };
    let received: unknown;
    socket.onmessage = (event: MessageEvent<unknown>) => {
      received = event.data;
    };
    deliver({ id: 1, type: "message", data: opaque });
    expect(received).toBe(opaque);
    deliver({ id: 1, type: "close", code: "invalid" });
    expect(socket.readyState).toBe(WebSocket.OPEN);
    deliver({ id: 1, type: "close", code: 1000, reason: "", wasClean: true });
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  } finally {
    channel.port1.close();
    channel.port2.close();
    globalThis.WebSocket = previous;
  }
});
