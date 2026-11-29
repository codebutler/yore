import { expect, spyOn, test } from "bun:test";
import { installPresenceProtocol } from "./protocol.ts";

test("stop prevents sending a presence payload built across suspension", async () => {
  const built = Promise.withResolvers<string>();
  const sends: unknown[] = [];
  const protocol = installPresenceProtocol(
    {
      makeAction: () => [
        (payload: unknown) => {
          sends.push(payload);
        },
        () => {},
      ],
      onPeerJoin: () => {},
    },
    { build: () => built.promise },
  );
  const announcement = protocol.announce("peer");
  protocol.stop();
  built.resolve("payload");
  await announcement;
  expect(sends).toEqual([]);
});

test("announce waits for delivery and reports the original asynchronous failure", async () => {
  const delivery = Promise.withResolvers<undefined>();
  const failure = new Error("presence transport failed");
  const logged = spyOn(console, "warn").mockImplementation(() => {});
  const protocol = installPresenceProtocol(
    {
      makeAction: () => [
        (_payload: unknown, target?: string) => (target ? delivery.promise : undefined),
        () => {},
      ],
      onPeerJoin: () => {},
    },
    { build: () => "payload" },
  );
  try {
    let completed = false;
    const announcement = protocol.announce("peer").then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    delivery.reject(failure);
    await announcement;
    expect(completed).toBe(true);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith("[presence:presence] announce failed:", failure);
  } finally {
    protocol.stop();
    logged.mockRestore();
  }
});
