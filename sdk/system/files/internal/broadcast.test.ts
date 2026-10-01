import { describe, expect, test } from "bun:test";
import { createVfsBroadcast } from "./broadcast.ts";

describe("VFS broadcast bridge", () => {
  test("posts and accepts structured-clone-safe change events", () => {
    let listener: ((event: MessageEvent<unknown>) => void) | undefined;
    const posted: unknown[] = [];
    const received: unknown[] = [];
    let closed = 0;
    let removed = 0;
    const owner = createVfsBroadcast(
      {
        postMessage: (value) => posted.push(value),
        addEventListener: (_type, fn) => (listener = fn),
        removeEventListener: (_type, fn) => {
          expect(fn).toBe(listener);
          removed++;
        },
        close: () => {
          closed++;
        },
      },
      (event) => received.push(event),
    );
    const event = { path: "/Home/Shared/new.txt", kind: "write", id: "1" };
    owner.post(event);
    listener?.({ data: event } as MessageEvent);
    listener?.({ data: { path: 42 } } as MessageEvent);
    expect(posted).toEqual([event]);
    expect(received).toEqual([event]);
    owner.dispose();
    owner.dispose();
    owner.post(event);
    listener?.({ data: event } as MessageEvent);
    expect(posted).toEqual([event]);
    expect(received).toEqual([event]);
    expect(closed).toBe(1);
    expect(removed).toBe(1);
  });
});
