import { expect, spyOn, test } from "bun:test";
import * as partials from "./partials-db.ts";
import type { WirePartialRecord } from "./partials-db.ts";
import * as transfer from "./transfer.ts";
import { required } from "../../sdk/std/testing/required.ts";

function record(reqId: string, blob = new Blob(["abc"])): WirePartialRecord {
  return {
    reqId,
    peerPubkey: "peer",
    proven: false,
    peerScreenName: "Peer",
    sourcePath: "/Shared/file",
    name: "file",
    hash: "hash",
    expectedSize: 3,
    receivedBytes: 3,
    blob,
    updatedAt: 1,
  };
}

class DeferredBlob extends Blob {
  readonly pending = Promise.withResolvers<ArrayBuffer>();
  override arrayBuffer(): Promise<ArrayBuffer> {
    return this.pending.promise;
  }
}
async function drain() {
  for (let n = 0; n < 8; n++) await Promise.resolve();
}

test("Wire restore skips database launch when its startup was already revoked", async () => {
  const all = spyOn(partials, "all").mockResolvedValue([]);
  const controller = new AbortController();
  controller.abort();
  try {
    await transfer.restoreFromIdb(controller.signal);
    expect(all).not.toHaveBeenCalled();
  } finally {
    all.mockRestore();
  }
});

test("Wire restore cannot publish a cancelled database result into a newer run", async () => {
  const remove = spyOn(partials, "remove").mockResolvedValue(undefined);
  const pending = Promise.withResolvers<WirePartialRecord[]>();
  const all = spyOn(partials, "all")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue([record("new-run")]);
  const controller = new AbortController();
  try {
    const old = transfer.restoreFromIdb(controller.signal);
    controller.abort();
    await transfer.restoreFromIdb();
    const current = required(
      transfer.snapshot().downloads.find((row) => row.reqId === "new-run"),
      "new restored row",
    );
    pending.resolve([record("old-run")]);
    await old;
    expect(transfer.snapshot().downloads.some((row) => row.reqId === "old-run")).toBe(false);
    expect(transfer.snapshot().downloads.find((row) => row.reqId === "new-run")).toBe(current);
    expect(current.status).toBe("paused");
    expect([...current.chunks.values()][0]).toEqual(new TextEncoder().encode("abc"));
  } finally {
    pending.resolve([]);
    all.mockRestore();
    await transfer.cancelAll();
    remove.mockRestore();
  }
});

test("Wire restore preserves original Blob failure after cancellation and skips late byte publication", async () => {
  const blob = new DeferredBlob();
  const all = spyOn(partials, "all").mockResolvedValue([record("old-bytes", blob)]);
  const controller = new AbortController();
  try {
    const old = transfer.restoreFromIdb(controller.signal);
    await drain();
    controller.abort();
    blob.pending.resolve(new ArrayBuffer(3));
    await old;
    expect(transfer.snapshot().downloads.some((row) => row.reqId === "old-bytes")).toBe(false);
    const failingBlob = new DeferredBlob();
    all.mockResolvedValue([record("failed-bytes", failingBlob)]);
    const secondController = new AbortController();
    const observed = transfer.restoreFromIdb(secondController.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await drain();
    secondController.abort();
    const failure = new Error("native Blob read failed");
    failingBlob.pending.reject(failure);
    expect(await observed).toBe(failure);
  } finally {
    blob.pending.resolve(new ArrayBuffer(0));
    all.mockRestore();
    await transfer.cancelAll();
  }
});
