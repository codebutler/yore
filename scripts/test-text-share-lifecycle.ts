// Runs only in an isolated test process: transport mocks must not replace
// networking modules in the repository's shared Bun test module cache.
import { mock } from "bun:test";
import { strict as assert } from "node:assert";

const joined = Promise.withResolvers<void>();
const transport = Promise.withResolvers<{ leave(): Promise<void> }>();
const left = Promise.withResolvers<void>();
const leaving = Promise.withResolvers<void>();
const order: string[] = [];
let joinFailure: Error | null = null;
mock.module("../sdk/net/yorelink/doc.ts", () => ({
  joinSession: async (options: { ydoc: { on(event: string, callback: () => void): void } }) => {
    options.ydoc.on("destroy", () => order.push("destroy"));
    joined.resolve();
    if (joinFailure) throw joinFailure;
    return transport.promise;
  },
}));
mock.module("../sdk/system/identity.ts", () => ({
  currentIdentity: () => ({ pubkey: "test", screenName: "Test" }),
  publicIdentity: async () => ({ pubkey: "test" }),
}));
mock.module("../sdk/system/appearance.ts", () => ({ cursorColorForPubkey: () => "#123456" }));
mock.module("../sdk/system/yorenet.ts", () => ({ networkState: { on: () => () => {} } }));

const share = await import("../apps/text/share.ts");
const entry = {
  editor: {
    getValue: () => "document",
    collaboration: (id: unknown) => order.push(id ? "attach" : "detach"),
  },
};
const descriptor = { roomId: "test", secret: "secret", hostPubkey: "host" };
const ready = share.startPeerSession(entry, descriptor);
const readyResult = ready.catch((error: unknown) => error);
await joined.promise;
let stopped = false;
const stop = share.stopSharing(entry).then(() => {
  stopped = true;
});
await Promise.resolve();
assert.equal(stopped, false);
transport.resolve({
  leave: async () => {
    order.push("leave");
    leaving.resolve();
    await left.promise;
  },
});
await leaving.promise;
assert.equal(stopped, false);
assert.deepEqual(order, ["attach", "detach", "leave"]);
left.resolve();
await stop;
assert.ok((await readyResult) instanceof Error);
assert.deepEqual(order, ["attach", "detach", "leave", "destroy"]);
assert.equal(share.isSharing(entry), false);

joinFailure = new Error("exact join failure");
let caught: unknown;
try {
  await share.startPeerSession(entry, descriptor);
} catch (error) {
  caught = error;
}
assert.equal(caught, joinFailure);
assert.equal(share.isSharing(entry), false);
assert.deepEqual(order.slice(-3), ["attach", "detach", "destroy"]);
await share.stopActiveSession();
