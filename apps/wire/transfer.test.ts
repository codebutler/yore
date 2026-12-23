import { expect, spyOn, test } from "bun:test";
import * as files from "../../sdk/system/files.ts";
import type { FileEntry } from "../../sdk/system/files.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as partials from "./partials-db.ts";
import type { WirePartialRecord } from "./partials-db.ts";
import * as peers from "./peer-state.ts";
import * as library from "./library.ts";
import * as net from "./net.ts";
import * as transfer from "./transfer.ts";

type ChunkMeta = Parameters<typeof net.send.xfChunk>[1];
async function fixture() {
  await transfer.cancelAll();
  peers.upsert("peer", { pubkey: "pubkey", screenName: "Peer" });
  peers.prove({
    keyOf: (peer) => (peer === "peer" ? "pubkey" : null),
    linkOf: () => 1,
    unproven: () => "",
    ask() {},
    proves: () => Promise.resolve(true),
    onChange: () => () => {},
  });
  const chunks: { bytes: Uint8Array; meta: ChunkMeta; peer: string }[] = [];
  const queued: Parameters<typeof net.send.xfQueued>[0][] = [];
  const errors: Parameters<typeof net.send.xfErr>[0][] = [];
  const read = spyOn(files, "read").mockResolvedValue({ body: "abc" });
  const write = spyOn(files, "write").mockResolvedValue({});
  const unique = spyOn(files, "uniqueName").mockResolvedValue("saved.bin");
  const put = spyOn(partials, "put").mockResolvedValue(undefined);
  const remove = spyOn(partials, "remove").mockResolvedValue(undefined);
  const all = spyOn(partials, "all").mockResolvedValue([]);
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  const mocks = [
    read,
    write,
    unique,
    put,
    remove,
    all,
    warning,
    spyOn(files, "folder").mockReturnValue("/Home/Shared"),
    spyOn(library, "isPathShared").mockReturnValue(true),
    spyOn(net.send, "xfChunk").mockImplementation(
      function (this: typeof net.send, bytes, meta, peer) {
        expect(this).toBe(net.send);
        chunks.push({ bytes, meta, peer });
      },
    ),
    spyOn(net.send, "xfQueued").mockImplementation((payload) => {
      queued.push(payload);
    }),
    spyOn(net.send, "xfErr").mockImplementation((payload) => {
      errors.push(payload);
    }),
    spyOn(net.send, "xfReq").mockImplementation(() => {}),
  ];
  return {
    read,
    write,
    unique,
    put,
    remove,
    all,
    warning,
    chunks,
    queued,
    errors,
    download(name = "incoming.bin") {
      const id = required(
        transfer.download({ peerPubkey: "pubkey", path: "/Shared/file", name, size: 3 }),
        "Wire fixture download",
      );
      return required(
        transfer.snapshot().downloads.find((row) => row.reqId === id),
        "Wire fixture download row",
      );
    },
    async dispose() {
      await transfer.cancelAll();
      for (const mock of mocks) mock.mockRestore();
      peers.reset();
    },
  };
}
async function drain() {
  for (let n = 0; n < 12; n++) await Promise.resolve();
}
const request = (id: string) => ({ reqId: id, path: `/Shared/${id}.bin` });

test("Wire upload slots stay parallel and queued stream completion is included in cancellation", async () => {
  const f = await fixture();
  const first = Promise.withResolvers<FileEntry>();
  const second = Promise.withResolvers<FileEntry>();
  const queued = Promise.withResolvers<FileEntry>();
  const fresh = Promise.withResolvers<FileEntry>();
  f.read.mockImplementation((path) =>
    path.endsWith("a.bin")
      ? first.promise
      : path.endsWith("b.bin")
        ? second.promise
        : path.endsWith("c.bin")
          ? queued.promise
          : fresh.promise,
  );
  try {
    const a = transfer.handleIncomingRequest(request("a"), "peer");
    const b = transfer.handleIncomingRequest(request("b"), "peer");
    await transfer.handleIncomingRequest(request("c"), "peer");
    expect(f.read.mock.calls.map(([path]) => path)).toEqual(["/Shared/a.bin", "/Shared/b.bin"]);
    expect(f.queued.map((row) => [row.reqId, row.position])).toEqual([["c", 1]]);
    first.resolve({ body: "abc" });
    await a;
    expect(f.read.mock.calls.map(([path]) => path)).toEqual([
      "/Shared/a.bin",
      "/Shared/b.bin",
      "/Shared/c.bin",
    ]);
    expect(f.queued.map((row) => [row.reqId, row.position])).toEqual([
      ["c", 1],
      ["c", 0],
    ]);
    let settled = false;
    const cancelled = transfer.cancelAll().then(() => {
      settled = true;
    });
    expect(transfer.snapshot()).toEqual({ uploads: [], downloads: [] });
    const d = transfer.handleIncomingRequest(request("d"), "peer");
    second.resolve({ body: "old-b" });
    await b;
    await drain();
    expect(settled).toBe(false);
    queued.resolve({ body: "old-c" });
    await cancelled;
    expect(f.chunks.map((row) => row.meta.reqId)).toEqual(["a"]);
    expect(settled).toBe(true);
    fresh.resolve({ body: "fresh" });
    await d;
    expect(f.chunks.map((row) => row.meta.reqId)).toEqual(["a", "d"]);
    expect(transfer.snapshot().uploads.map((row) => row.reqId)).toEqual(["d"]);
  } finally {
    first.resolve({});
    second.resolve({});
    queued.resolve({});
    fresh.resolve({});
    await f.dispose();
  }
});

test("Wire preserves native offset/length coercion and truthy hash strict comparison", async () => {
  const f = await fixture();
  const hints: string[] = [];
  const offset = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(offset);
      hints.push(`offset:${hint}`);
      return 1;
    },
  };
  const length = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(length);
      hints.push(`length:${hint}`);
      return 1;
    },
  };
  try {
    await transfer.handleIncomingRequest({ ...request("slice"), offset, length }, "peer");
    expect(hints).toEqual(["offset:number", "length:number"]);
    expect(required(f.chunks[0], "Wire sent slice").bytes).toEqual(new TextEncoder().encode("b"));
    const hash = {
      toString() {
        throw new Error("hash must not be coerced");
      },
    };
    await transfer.handleIncomingRequest({ ...request("hash"), hash }, "peer");
    expect(f.errors.some((row) => row.reqId === "hash" && row.error === "EHASH")).toBe(true);
  } finally {
    await f.dispose();
  }
});

test("Wire cancellation joins parallel partial writes then deletes their late stored snapshot", async () => {
  const f = await fixture();
  const pendingPut = Promise.withResolvers<undefined>();
  const pendingName = Promise.withResolvers<string>();
  const stored = new Map<string, WirePartialRecord>();
  f.put.mockImplementation(async (record) => {
    await pendingPut.promise;
    stored.set(record.reqId, record);
  });
  f.remove.mockImplementation((id) => {
    stored.delete(id);
    return Promise.resolve();
  });
  f.unique.mockReturnValue(pendingName.promise);
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1, 2, 3]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 1,
      done: true,
    });
    expect(f.put).toHaveBeenCalledTimes(1);
    expect(f.unique).toHaveBeenCalledTimes(1);
    let settled = false;
    const cancelled = transfer.cancelAll().then(() => {
      settled = true;
    });
    expect(f.remove).toHaveBeenCalledTimes(1);
    await drain();
    expect(settled).toBe(false);
    pendingPut.resolve(undefined);
    await drain();
    expect(f.remove).toHaveBeenCalledTimes(2);
    expect(stored.has(dl.reqId)).toBe(false);
    expect(settled).toBe(false);
    pendingName.resolve("late.bin");
    await cancelled;
    expect(f.write).not.toHaveBeenCalled();
    expect(transfer.snapshot().downloads).toEqual([]);
  } finally {
    pendingPut.resolve(undefined);
    pendingName.resolve("late.bin");
    await f.dispose();
  }
});

test("Wire old-run final removal cannot delete a partial id claimed by a newer restored row", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<undefined>();
  f.put.mockImplementation(async () => {
    await pending.promise;
  });
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 2,
      done: true,
    });
    const cancelled = transfer.cancelAll();
    f.all.mockResolvedValue([
      {
        reqId: dl.reqId,
        peerPubkey: "pubkey",
        peerScreenName: "Peer",
        sourcePath: "/Shared/new",
        name: "new.bin",
        hash: "hash",
        expectedSize: 3,
        receivedBytes: 3,
        blob: new Blob(["new"]),
        updatedAt: 1,
      },
    ]);
    await transfer.restoreFromIdb();
    const current = required(transfer.snapshot().downloads[0], "new restored owner");
    const deletes = f.remove.mock.calls.length;
    pending.resolve(undefined);
    await cancelled;
    expect(f.remove).toHaveBeenCalledTimes(deletes);
    expect(transfer.snapshot().downloads[0]).toBe(current);
    expect(current.status).toBe("paused");
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire cancellation joins an admitted VFS write but does not publish its late completion", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<FileEntry>();
  f.write.mockReturnValue(pending.promise);
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1, 2, 3]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 1,
      done: true,
    });
    await drain();
    expect(f.write).toHaveBeenCalledTimes(1);
    let settled = false;
    const cancelled = transfer.cancelAll().then(() => {
      settled = true;
    });
    await drain();
    expect(settled).toBe(false);
    pending.resolve({ path: "/Home/Shared/saved.bin" });
    await cancelled;
    expect(dl.status).toBe("cancelled");
    expect(dl.savePath).toBeNull();
    expect(transfer.snapshot().downloads).toEqual([]);
  } finally {
    pending.resolve({});
    await f.dispose();
  }
});

test("Wire cancellation preserves original partial-delete rejection identity", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<undefined>();
  f.remove.mockReturnValue(pending.promise);
  try {
    f.download();
    const observed = transfer.cancelAll().then(
      () => undefined,
      (error: unknown) => error,
    );
    const failure = new Error("native deletion failed");
    pending.reject(failure);
    expect(await observed).toBe(failure);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire legacy chunk fields preserve native numeric hints, bytes identity and Symbol/BigInt failures", async () => {
  const f = await fixture();
  const hints: string[] = [];
  try {
    const dl = f.download();
    const seq = {
      [Symbol.toPrimitive](hint: string) {
        expect(this).toBe(seq);
        hints.push(hint);
        return 0;
      },
    };
    const bytes = new Uint8Array([1, 2, 3]);
    transfer.handleIncomingChunk(bytes, "peer", { reqId: dl.reqId, seq, total: "2", done: false });
    expect(hints).toEqual(["number"]);
    expect(dl.chunks.get(0)).toBe(bytes);
    expect(dl.total).toBe(2);
    expect(() => {
      transfer.handleIncomingChunk(null, "peer", { reqId: dl.reqId, seq: Symbol("seq") });
    }).toThrow(TypeError);
    expect(() => {
      transfer.handleIncomingChunk(bytes, "peer", { reqId: dl.reqId, seq: 1n });
    }).toThrow(TypeError);
    const failure = new Error("native numeric coercion failed");
    const rejected = {
      [Symbol.toPrimitive]() {
        throw failure;
      },
    };
    let observed: unknown;
    try {
      transfer.handleIncomingChunk(bytes, "peer", { reqId: dl.reqId, seq: rejected });
    } catch (error) {
      observed = error;
    }
    expect(observed).toBe(failure);
  } finally {
    await f.dispose();
  }
});

test("Wire partial snapshots start eagerly in parallel and cancellation waits for both", async () => {
  const f = await fixture();
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  f.put.mockImplementation(() => (f.put.mock.calls.length === 1 ? first.promise : second.promise));
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 3,
      done: true,
    });
    transfer.handleIncomingChunk(new Uint8Array([2]), "peer", {
      reqId: dl.reqId,
      seq: 1,
      total: 3,
      done: true,
    });
    expect(f.put).toHaveBeenCalledTimes(2);
    const one = required(f.put.mock.calls[0], "first partial snapshot")[0];
    const two = required(f.put.mock.calls[1], "second partial snapshot")[0];
    expect(new Uint8Array(await one.blob.arrayBuffer())).toEqual(new Uint8Array([1]));
    expect(new Uint8Array(await two.blob.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
    let settled = false;
    const cancelled = transfer.cancelAll().then(() => {
      settled = true;
    });
    first.resolve(undefined);
    await drain();
    expect(settled).toBe(false);
    expect(f.remove).toHaveBeenCalledTimes(1);
    second.resolve(undefined);
    await cancelled;
    expect(f.remove).toHaveBeenCalledTimes(2);
  } finally {
    first.resolve(undefined);
    second.resolve(undefined);
    await f.dispose();
  }
});

test("Wire cancellation retains both original cleanup failures after an admitted partial write", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<undefined>();
  const initialFailure = new Error("initial delete failed");
  const finalFailure = new Error("final delete failed");
  f.put.mockReturnValue(pending.promise);
  f.remove.mockRejectedValueOnce(initialFailure).mockRejectedValueOnce(finalFailure);
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 2,
      done: true,
    });
    const observed = transfer.cancelAll().then(
      () => undefined,
      (error: unknown) => error,
    );
    pending.resolve(undefined);
    const failure = await observed;
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError)) throw new Error("expected both cleanup failures");
    expect(failure.errors).toEqual([initialFailure, finalFailure]);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire failed partial puts retain their existing logged policy while cancellation drains them", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<undefined>();
  f.put.mockReturnValue(pending.promise);
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 2,
      done: true,
    });
    const cancelled = transfer.cancelAll();
    const failure = new Error("partial write refused");
    pending.reject(failure);
    await cancelled;
    expect(f.warning).toHaveBeenCalledWith("[wire/transfer] persist failed", failure);
    expect(f.remove).toHaveBeenCalledTimes(2);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire returned request errors stay with their existing caller rather than reporting twice on retirement", async () => {
  const f = await fixture();
  const failure = new Error("diagnostic failed");
  f.warning.mockImplementation(() => {
    throw failure;
  });
  const unsubscribe = transfer.subscribe((snapshot) => {
    if (snapshot.uploads.length) throw new Error("subscriber failed");
  });
  try {
    const observed = transfer.handleIncomingRequest(request("returned"), "peer").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(await observed).toBe(failure);
    unsubscribe();
    await transfer.cancelAll();
  } finally {
    unsubscribe();
    f.warning.mockImplementation(() => {});
    await f.dispose();
  }
});

test("Wire completed-row clearing cannot resurrect an admitted partial after final cleanup", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<undefined>();
  const stored = new Map<string, WirePartialRecord>();
  f.put.mockImplementation(async (record) => {
    await pending.promise;
    stored.set(record.reqId, record);
  });
  f.remove.mockImplementation((id) => {
    stored.delete(id);
    return Promise.resolve();
  });
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1, 2, 3]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 1,
      done: true,
    });
    await drain();
    expect(dl.status).toBe("complete");
    expect(f.remove).toHaveBeenCalledTimes(1);
    transfer.clearCompleted();
    expect(transfer.snapshot().downloads).toEqual([]);
    let settled = false;
    const cancelled = transfer.cancelAll().then(() => {
      settled = true;
    });
    await drain();
    expect(settled).toBe(false);
    pending.resolve(undefined);
    await cancelled;
    expect(f.remove).toHaveBeenCalledTimes(2);
    expect(stored.has(dl.reqId)).toBe(false);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});

test("Wire refuses to send what a symbolic link leads to", async () => {
  const f = await fixture();
  const link = spyOn(library, "isThroughLink").mockResolvedValue(true);
  try {
    await transfer.handleIncomingRequest(request("key"), "peer");
    expect(f.errors.map((each) => each.error)).toEqual(["EFORBIDDEN"]);
  } finally {
    link.mockRestore();
    await f.dispose();
  }
});

test("Wire canceled returned reads preserve their native failure once through their caller", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<FileEntry>();
  f.read.mockReturnValue(pending.promise);
  try {
    const observed = transfer.handleIncomingRequest(request("read"), "peer").then(
      () => undefined,
      (error: unknown) => error,
    );
    const cancelled = transfer.cancelAll();
    const failure = new Error("native file read failed");
    pending.reject(failure);
    expect(await observed).toBe(failure);
    await cancelled;
    expect(f.errors).toEqual([]);
  } finally {
    pending.resolve({});
    await f.dispose();
  }
});

test("Wire canceled queued reads retain the original failure in background retirement", async () => {
  const f = await fixture();
  const first = Promise.withResolvers<FileEntry>();
  const second = Promise.withResolvers<FileEntry>();
  const third = Promise.withResolvers<FileEntry>();
  f.read.mockImplementation((path) =>
    path.endsWith("a.bin")
      ? first.promise
      : path.endsWith("b.bin")
        ? second.promise
        : third.promise,
  );
  try {
    const a = transfer.handleIncomingRequest(request("a"), "peer");
    const b = transfer.handleIncomingRequest(request("b"), "peer");
    await transfer.handleIncomingRequest(request("c"), "peer");
    first.resolve({ body: "first" });
    await a;
    const observed = transfer.cancelAll().then(
      () => undefined,
      (error: unknown) => error,
    );
    const failure = new Error("queued native read failed");
    third.reject(failure);
    second.resolve({ body: "old" });
    await b;
    expect(await observed).toBe(failure);
  } finally {
    first.resolve({});
    second.resolve({});
    third.resolve({});
    await f.dispose();
  }
});

test("Wire hash refusal remains refused when removing its partial fails", async () => {
  const f = await fixture();
  const failure = new Error("refused partial could not be deleted");
  f.remove.mockRejectedValueOnce(failure);
  try {
    const id = required(
      transfer.download({
        peerPubkey: "pubkey",
        path: "/Shared/file",
        name: "invalid.bin",
        hash: "wrong",
      }),
      "hash fixture download",
    );
    transfer.handleIncomingChunk(new Uint8Array([1, 2, 3]), "peer", {
      reqId: id,
      seq: 0,
      total: 1,
      done: true,
    });
    const end = Date.now() + 1000;
    while (!f.warning.mock.calls.length && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.warning).toHaveBeenCalledWith("[wire/transfer] finish failed", failure);
    expect(f.write).not.toHaveBeenCalled();
    const dl = required(
      transfer.snapshot().downloads.find((row) => row.reqId === id),
      "failed hash row",
    );
    expect(dl.status).toBe("failed");
    expect(dl.errorCode).toBe("EHASH");
  } finally {
    await f.dispose();
  }
});

test("Wire checks a file without a hash by its length, and says so", async () => {
  const f = await fixture();
  /** A finished download: of `size` bytes, says its listing, `sent` its sender. */
  const finished = async (size: number, sent: number | undefined, hash?: string) => {
    const reqId = required(
      transfer.download({ peerPubkey: "pubkey", path: "/Shared/file", name: "a", size, hash }),
      "download",
    );
    const bytes = new TextEncoder().encode("abc");
    transfer.handleIncomingChunk(bytes, "peer", {
      reqId,
      seq: 0,
      total: 1,
      done: true,
      size: sent,
    });
    const done = required(
      transfer.snapshot().downloads.find((row) => row.reqId === reqId),
      "row",
    );
    for (let n = 0; n < 200 && done.status === "transferring"; n++) await Bun.sleep(1);
    return [done.status, done.errorCode ?? done.checkedBy];
  };
  const hash = new Bun.CryptoHasher("sha256").update("abc").digest("hex");
  try {
    expect(await finished(3, 3, hash)).toEqual(["complete", "hash"]);
    expect(await finished(3, undefined)).toEqual(["complete", "size"]);
    // A link says no length: the sender does.
    expect(await finished(0, 3)).toEqual(["complete", "size"]);
    expect(await finished(0, undefined)).toEqual(["complete", null]);
    // An older Yore says none, and its listing may have guessed.
    expect(await finished(4, undefined)).toEqual(["complete", null]);
    f.write.mockClear();
    expect(await finished(3, 4)).toEqual(["failed", "ESIZE"]);
    expect(await finished(0, 2)).toEqual(["failed", "ESIZE"]);
    expect(f.write).not.toHaveBeenCalled();
  } finally {
    await f.dispose();
  }
});

test("Wire says a file's whole length with every part of it, and drops what is taken back", async () => {
  const f = await fixture();
  try {
    await transfer.handleIncomingRequest({ ...request("part"), offset: 1 }, "peer");
    expect(f.chunks.map(({ bytes, meta }) => [bytes.byteLength, meta.size])).toEqual([[2, 3]]);
    f.chunks.length = 0;
    const running = ["a", "b"].map((id) => transfer.handleIncomingRequest(request(id), "peer"));
    await transfer.handleIncomingRequest(request("c"), "peer");
    expect(f.queued.map(({ reqId }) => reqId)).toEqual(["c"]);
    transfer.handleIncomingError({ reqId: "c", error: "ECANCELLED" }, "peer");
    await Promise.all(running);
    await drain();
    expect(f.chunks.map(({ meta }) => meta.reqId)).toEqual(["a", "b"]);
  } finally {
    await f.dispose();
  }
});

test("Wire legacy chunk lookup preserves its two getter reads and native unknown-key lookup", async () => {
  const f = await fixture();
  try {
    const dl = f.download();
    let reads = 0;
    const framing = {
      get reqId(): unknown {
        reads++;
        return reads === 1 ? { truthy: true } : dl.reqId;
      },
      seq: 0,
      total: 2,
      done: false,
    };
    const bytes = new Uint8Array([7]);
    transfer.handleIncomingChunk(bytes, "peer", framing);
    expect(reads).toBe(2);
    expect(dl.chunks.get(0)).toBe(bytes);
  } finally {
    await f.dispose();
  }
});

test("Wire individual cancellation wins over the final chunk's later completion", async () => {
  const f = await fixture();
  let cancelled = false;
  let row: transfer.UploadState | undefined;
  const unsubscribe = transfer.subscribe((snapshot) => {
    const upload = snapshot.uploads.find((item) => item.reqId === "last-chunk");
    if (upload?.sent === 1 && !cancelled) {
      cancelled = true;
      row = upload;
      transfer.cancelUpload(upload.reqId);
    }
  });
  try {
    await transfer.handleIncomingRequest(request("last-chunk"), "peer");
    expect(cancelled).toBe(true);
    expect(required(row, "cancelled last chunk row").status).toBe("cancelled");
  } finally {
    unsubscribe();
    await f.dispose();
  }
});

test("Wire concurrent finish and cancel share pending removal and report its original failure once", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers<undefined>();
  const failure = new Error("shared initial removal failed");
  f.put.mockReturnValue(pending.promise);
  f.remove.mockRejectedValueOnce(failure);
  try {
    const dl = f.download();
    transfer.handleIncomingChunk(new Uint8Array([1, 2, 3]), "peer", {
      reqId: dl.reqId,
      seq: 0,
      total: 1,
      done: true,
    });
    await drain();
    expect(dl.status).toBe("complete");
    const observed = transfer.cancelAll().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(f.remove).toHaveBeenCalledTimes(1);
    pending.resolve(undefined);
    expect(await observed).toBe(failure);
    expect(f.remove).toHaveBeenCalledTimes(2);
    expect(f.warning).toHaveBeenCalledWith("[wire/transfer] finish failed", failure);
  } finally {
    pending.resolve(undefined);
    await f.dispose();
  }
});
