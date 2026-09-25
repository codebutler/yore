import { describe, expect, test } from "bun:test";
import { createVfsBroadcast } from "./broadcast.ts";

describe("VFS broadcast bridge", () => {
  test("posts and accepts structured-clone-safe change events", () => {
    let listener: ((event: MessageEvent<unknown>) => void) | undefined;
    const posted: unknown[] = [];
    const received: unknown[] = [];
    const send = createVfsBroadcast(
      {
        postMessage: (value) => posted.push(value),
        addEventListener: (_type, fn) => (listener = fn),
      },
      (event) => received.push(event),
    );
    const event = { path: "/Home/Shared/new.txt", kind: "write", id: "1" };
    send(event);
    listener?.({ data: event } as MessageEvent);
    listener?.({ data: { path: 42 } } as MessageEvent);
    expect(posted).toEqual([event]);
    expect(received).toEqual([event]);
  });
});
