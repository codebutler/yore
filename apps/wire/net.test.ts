import { expect, spyOn, test } from "bun:test";
import { Room } from "../../sdk/net/rooms.ts";
import { noteNativeRoom } from "../../sdk/net/internal/room-proof.ts";
import { decidedProof } from "../../sdk/system/yorenet/internal/testing/fake-connections.ts";
import * as rooms from "../../sdk/net/rooms.ts";
import * as identity from "../../sdk/system/identity.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as net from "./net.ts";
import * as library from "./library.ts";
import * as peers from "./peer-state.ts";
import {
  ACT_CHAT,
  ACT_HELLO,
  ACT_HIT,
  ACT_LS_REQ,
  ACT_LS_RESP,
  ACT_PING,
  ACT_PONG,
  ACT_SEARCH,
  ACT_XF_REQ,
  ACT_XF_CHK,
  ACT_XF_ERR,
  ACT_XF_Q,
  PROTOCOL_VERSION,
} from "./protocol.ts";

type Receive = (data: unknown, peer: unknown, meta: unknown) => void;
function fixture(options: { join?: Promise<Room>; onSend?: (name: string) => void } = {}) {
  const receives = new Map<string, Receive>();
  const sent: Array<{ name: string; data: unknown; peer: unknown; meta: unknown }> = [];
  let leaves = 0;
  const native = {
    makeAction(
      name: string,
    ): [(data: unknown, peer?: unknown, meta?: unknown) => void, (handler: Receive) => void] {
      return [
        (data, peer, meta) => {
          sent.push({ name, data, peer, meta });
          options.onSend?.(name);
        },
        (handler) => {
          receives.set(name, handler);
        },
      ];
    },
    onPeerJoin(_handler: (peer: string) => void) {},
    onPeerLeave(_handler: (peer: string) => void) {},
    getPeers: () => ({}),
    leave() {
      leaves++;
    },
  };
  // Exercise the actual SDK constructor and its private fields with a
  // finite in-memory native transport, then prove the resulting class identity.
  const candidate: unknown = Reflect.construct(Room, ["wire-test", native, "self"]);
  if (!(candidate instanceof Room)) throw new Error("Room constructor did not produce a Room");
  const room = candidate;
  noteNativeRoom(room, {
    native,
    app: "yore-wire",
    name: "wire-test",
    proof: decidedProof(new Map()),
  });
  const card: identity.PublicIdentity = {
    pubkey: "a".repeat(64),
    screenName: "Tester",
    profile: "",
  };
  const mocks = [
    spyOn(rooms, "join").mockImplementation(() => options.join ?? Promise.resolve(room)),
    spyOn(identity, "publicIdentity").mockResolvedValue(card),
    spyOn(identity, "currentIdentity").mockReturnValue(card),
  ];
  peers.reset();
  return {
    room,
    sent,
    card,
    leaves: () => leaves,
    receive(name: string, data: unknown, peer = "peer", meta: unknown = null) {
      required(receives.get(name), `channel ${name}`)(data, peer, meta);
    },
    async dispose() {
      await Promise.allSettled([net.stop()]);
      for (const mock of mocks) mock.mockRestore();
      room.leave();
      peers.reset();
    },
  };
}
async function drain() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function requestId(value: unknown): string {
  if (!object(value) || typeof value.reqId !== "string")
    throw new Error("Expected a wire request id");
  return value.reqId;
}
const file: library.SearchHit = {
  name: "song.wav",
  size: 4,
  ext: "wav",
  kind: "audio",
  mime: "audio/wav",
  path: "/share/song.wav",
  hash: null,
  meta: null,
};

test("Wire sender use before startup fails explicitly instead of asserting absent methods", () => {
  expect(() => {
    net.send.xfReq({ v: PROTOCOL_VERSION, reqId: "early", path: "/file" }, "peer");
  }).toThrow(new TypeError("[wire/net] sender used before start"));
});

test("Wire dispatch admits valid DTOs without copying legacy transfer hints or chunk metadata", async () => {
  const f = fixture();
  const requests: unknown[] = [];
  const chunks: Array<[Uint8Array, unknown]> = [];
  const chats: unknown[] = [];
  const errors: unknown[] = [];
  const queued: unknown[] = [];
  try {
    await net.start({
      onXfReq(payload) {
        requests.push(payload);
      },
      onXfChunk(bytes, _peer, meta) {
        chunks.push([bytes, meta]);
      },
      onChat(payload) {
        chats.push(payload);
      },
      onXfErr(payload) {
        errors.push(payload);
      },
      onXfQueued(payload) {
        queued.push(payload);
      },
    });
    const request = {
      v: 999,
      reqId: "transfer",
      path: "/share/song.wav",
      offset: "2",
      length: true,
      hash: { legacy: "hash" },
      extra: { retained: true },
    };
    f.receive(ACT_XF_REQ, request);
    expect(requests).toEqual([request]);
    expect(requests[0]).toBe(request);
    const bytes = new Uint8Array([1, 2]);
    const meta = {
      v: 999,
      reqId: "transfer",
      seq: 0,
      total: 1,
      done: true,
      extra: { retained: true },
    };
    f.receive(ACT_XF_CHK, bytes, "peer", meta);
    f.receive(ACT_XF_CHK, bytes, "peer", "legacy framing");
    expect(chunks[0]?.[0]).toBe(bytes);
    expect(chunks[0]?.[1]).toBe(meta);
    expect(chunks[1]?.[1]).toBe("legacy framing");
    const chat = {
      v: 999,
      body: "hello",
      fromPubkey: "peer",
      screenName: "Peer",
      ts: 1,
      extra: { retained: true },
    };
    const error = { v: 999, reqId: "transfer", error: "EHASH", extra: 7 };
    const queue = { v: 999, reqId: "transfer", position: 2, extra: 7 };
    f.receive(ACT_CHAT, chat);
    f.receive(ACT_XF_ERR, error);
    f.receive(ACT_XF_Q, queue);
    expect(chats[0]).toBe(chat);
    expect(errors[0]).toBe(error);
    expect(queued[0]).toBe(queue);
    for (const payload of [null, [], {}, { reqId: 7, path: "/share" }, { reqId: "x", path: 7 }])
      f.receive(ACT_XF_REQ, payload);
    f.receive(ACT_CHAT, { body: "bad", fromPubkey: 7 });
    f.receive(ACT_XF_ERR, { reqId: "x", error: { bad: true } });
    f.receive(ACT_XF_Q, { reqId: "x", position: "2" });
    expect(requests).toHaveLength(1);
    expect(chats).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(queued).toHaveLength(1);
  } finally {
    await f.dispose();
  }
});

test("Wire hit admission retains payload/file/metadata identity, ignores unconsumed version, and keeps absent files compatible", async () => {
  const f = fixture();
  const received: unknown[] = [];
  try {
    await net.start();
    const reqId = required(
      net.search("song", null, (payload) => {
        received.push(payload);
      }),
      "search request",
    );
    const metadata = { title: "Song", width: 3, custom: { retained: true } };
    const hitFile = { ...file, meta: metadata };
    const payload = {
      v: 999,
      reqId,
      screenName: "Peer",
      fromPubkey: "key",
      files: [hitFile],
      extra: { retained: true },
    };
    f.receive(ACT_HIT, payload);
    expect(received[0]).toBe(payload);
    expect(payload.files[0]).toBe(hitFile);
    expect(payload.files[0]?.meta).toBe(metadata);
    const empty = { reqId, screenName: "Peer" };
    f.receive(ACT_HIT, empty);
    expect(received[1]).toBe(empty);
    const nullFiles = { reqId, screenName: "Peer", files: null };
    f.receive(ACT_HIT, nullFiles);
    expect(received[2]).toBe(nullFiles);
    f.receive(ACT_HIT, { ...payload, files: [{ ...hitFile, meta: { width: "bad" } }] });
    f.receive(ACT_HIT, { ...payload, files: false });
    f.receive(ACT_HIT, { ...payload, files: [{ ...file, size: "4" }] });
    expect(received).toHaveLength(3);
  } finally {
    await f.dispose();
  }
});

test("Wire preserves search kind filtering and only checks version on versioned request routes", async () => {
  const f = fixture();
  const search = spyOn(library, "search").mockReturnValue([file]);
  const upsert = spyOn(peers, "upsert");
  try {
    await net.start();
    const hello = { v: 999, pubkey: "peer-key", screenName: "Peer", libCount: 2, extra: 7 };
    f.receive(ACT_HELLO, hello);
    expect(upsert.mock.calls[0]?.[1]).toBe(hello);
    f.receive(ACT_HELLO, { pubkey: 7 });
    expect(upsert).toHaveBeenCalledTimes(1);
    f.receive(ACT_SEARCH, { v: PROTOCOL_VERSION, reqId: "search", query: "song", kind: false });
    expect(search.mock.calls[0]).toEqual(["song", null, 50]);
    f.receive(ACT_SEARCH, {
      v: PROTOCOL_VERSION,
      reqId: "unknown-kind",
      query: "song",
      kind: "invented",
    });
    f.receive(ACT_SEARCH, { v: 999, reqId: "wrong-version", query: "song", kind: null });
    f.receive(ACT_SEARCH, { v: PROTOCOL_VERSION, reqId: "bad-query", query: 7, kind: null });
    expect(search).toHaveBeenCalledTimes(1);
    f.receive(ACT_PING, { v: PROTOCOL_VERSION, reqId: "ping", ts: 1 });
    f.receive(ACT_PING, { v: 999, reqId: "old-ping", ts: 1 });
    expect(f.sent.filter((item) => item.name === ACT_PONG)).toHaveLength(1);
  } finally {
    search.mockRestore();
    upsert.mockRestore();
    await f.dispose();
  }
});

test("Wire stop leaves immediately, preserves eager parallel callbacks and drains their exact native completions", async () => {
  const f = fixture();
  const first = Promise.withResolvers<number>();
  const second = Promise.withResolvers<undefined>();
  const calls: string[] = [];
  const failure = { callback: "failed" };
  const own = spyOn(AsyncRetirement.prototype, "own");
  try {
    await net.start({
      onXfReq() {
        calls.push("request");
        return first.promise;
      },
      onChat() {
        calls.push("chat");
        return second.promise;
      },
    });
    f.receive(ACT_XF_REQ, { reqId: "r", path: "/file" });
    f.receive(ACT_CHAT, { body: "hello", fromPubkey: "peer" });
    expect(calls).toEqual(["request", "chat"]);
    expect(own.mock.calls.some(([completion]) => completion === first.promise)).toBe(true);
    expect(own.mock.calls.some(([completion]) => completion === second.promise)).toBe(true);
    const stopped = net.stop();
    expect(f.room.joined).toBe(false);
    expect(f.leaves()).toBe(1);
    expect(net.stop()).toBe(stopped);
    let settled = false;
    const result = stopped.then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    first.reject(failure);
    second.resolve(undefined);
    expect(await result).toBe(failure);
    f.receive(ACT_CHAT, { body: "late", fromPubkey: "peer" });
    expect(calls).toEqual(["request", "chat"]);
  } finally {
    first.resolve(1);
    second.resolve(undefined);
    own.mockRestore();
    await f.dispose();
  }
});

test("Wire stop settles pending browse/ping offline exactly once and ignores late responses", async () => {
  const f = fixture();
  let browseSettles = 0;
  let pingSettles = 0;
  try {
    await net.start();
    const browse = net.lsReq("peer", "/").then((value) => {
      browseSettles++;
      return value;
    });
    const ping = net.ping("peer").then((value) => {
      pingSettles++;
      return value;
    });
    const browseId = requestId(
      required(
        f.sent.find((item) => item.name === ACT_LS_REQ),
        "browse send",
      ).data,
    );
    const pingId = requestId(
      required(
        f.sent.find((item) => item.name === ACT_PING),
        "ping send",
      ).data,
    );
    await net.stop();
    expect(await browse).toEqual({ ok: false, error: "EOFFLINE" });
    expect(await ping).toBe(null);
    f.receive(ACT_LS_RESP, { reqId: browseId, path: "/", entries: [] });
    f.receive(ACT_PONG, { reqId: pingId });
    await drain();
    expect(browseSettles).toBe(1);
    expect(pingSettles).toBe(1);
  } finally {
    await f.dispose();
  }
});

test("Wire cancels late room acquisition before startup and stop finish", async () => {
  const pending = Promise.withResolvers<Room>();
  const f = fixture({ join: pending.promise });
  try {
    const started = net.start();
    await drain();
    const stopped = net.stop();
    let settled = false;
    const result = stopped.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    pending.resolve(f.room);
    await started;
    await result;
    expect(f.room.joined).toBe(false);
    expect(f.leaves()).toBe(1);
    expect(net.isStarted()).toBe(false);
  } finally {
    pending.resolve(f.room);
    await f.dispose();
  }
});

test("Wire owns the async browse handler and its subscriber's exact native completion", async () => {
  const f = fixture();
  const pending = Promise.withResolvers<number>();
  const received: unknown[] = [];
  const list = spyOn(library, "listTree").mockResolvedValue([{ name: "share", kind: "folder" }]);
  const own = spyOn(AsyncRetirement.prototype, "own");
  const failure = { browse: "subscriber failed" };
  try {
    await net.start({
      onLsReq(payload) {
        received.push(payload);
        return pending.promise;
      },
    });
    const payload = { v: PROTOCOL_VERSION, reqId: "browse", path: "/", extra: { retained: true } };
    f.receive(ACT_LS_REQ, payload);
    await drain();
    expect(received[0]).toBe(payload);
    expect(own.mock.calls.some(([completion]) => completion === pending.promise)).toBe(true);
    const stopped = net.stop();
    let finished = false;
    const result = stopped.then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    pending.reject(failure);
    expect(await result).toBe(failure);
  } finally {
    pending.resolve(1);
    list.mockRestore();
    own.mockRestore();
    await f.dispose();
  }
});

test("a stopped browse await cannot send into or notify a replacement Wire run", async () => {
  const first = fixture();
  const pending = Promise.withResolvers<library.ListEntry[]>();
  const list = spyOn(library, "listTree").mockImplementation(() => pending.promise);
  const calls: string[] = [];
  let second: ReturnType<typeof fixture> | undefined;
  try {
    await net.start({
      onLsReq() {
        calls.push("old");
      },
    });
    first.receive(ACT_LS_REQ, { v: PROTOCOL_VERSION, reqId: "old-browse", path: "/" });
    let stoppedSettled = false;
    const stopped = net.stop().then(() => {
      stoppedSettled = true;
    });
    second = fixture();
    await net.start({
      onLsReq() {
        calls.push("new");
      },
    });
    expect(stoppedSettled).toBe(false);
    pending.resolve([{ name: "late", kind: "folder" }]);
    await stopped;
    expect(calls).toEqual([]);
    expect(first.sent.filter((item) => item.name === ACT_LS_RESP)).toEqual([]);
    expect(second.sent.filter((item) => item.name === ACT_LS_RESP)).toEqual([]);
    expect(second.room.joined).toBe(true);
    expect(net.isStarted()).toBe(true);
  } finally {
    pending.resolve([]);
    list.mockRestore();
    if (second) await second.dispose();
    await first.dispose();
  }
});

test("browse and pong replies retain their original version-agnostic correlation and entries identity", async () => {
  const f = fixture();
  try {
    await net.start();
    const pending = net.lsReq("peer", "/");
    const reqId = requestId(
      required(
        f.sent.find((item) => item.name === ACT_LS_REQ),
        "browse request",
      ).data,
    );
    f.receive(ACT_LS_RESP, {
      v: 999,
      reqId,
      path: "/",
      entries: [{ kind: "file", name: "bad", size: "4", ext: "wav", hash: null }],
    });
    let settled = false;
    const result = pending.then((value) => {
      settled = true;
      return value;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    const entries: library.ListEntry[] = [{ name: "share", kind: "folder" }];
    f.receive(ACT_LS_RESP, { v: 999, reqId, path: "/", entries, extra: { retained: true } });
    const response = await result;
    expect(response).toEqual({ ok: true, path: "/", entries });
    expect(response.entries).toBe(entries);
    const ping = net.ping("peer");
    const pingId = requestId(
      required(
        f.sent.find((item) => item.name === ACT_PING),
        "ping request",
      ).data,
    );
    f.receive(ACT_PONG, { v: 999, reqId: pingId, ts: "ignored" });
    expect(await ping).toBeNumber();
  } finally {
    await f.dispose();
  }
});

test("public Wire chat preserves native String coercion and its existing caught error policy", async () => {
  const f = fixture();
  const hints: string[] = [];
  const body = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(body);
      hints.push(hint);
      return "message";
    },
  };
  const failure = { chat: "coercion failed" };
  const bad = {
    toString(): string {
      // Deliberate foreign-input oracle: the existing catch must retain this identity.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    },
  };
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await net.start();
    net.sendChat(body);
    net.sendChat(0);
    net.sendChat(Symbol("message"));
    net.sendChat(bad);
    const bodies = f.sent
      .filter((item) => item.name === ACT_CHAT)
      .map((item) => {
        if (!object(item.data)) throw new Error("Chat sender did not produce an object");
        return item.data.body;
      });
    expect(bodies).toEqual(["message", "", "Symbol(message)"]);
    expect(hints).toEqual(["string"]);
    expect(warn.mock.calls[0]?.[1]).toBe(failure);
  } finally {
    warn.mockRestore();
    await f.dispose();
  }
});

test("Wire startup and stop retain the original failed acquisition identity", async () => {
  const pending = Promise.withResolvers<Room>();
  const failure = { join: "acquisition failed" };
  const f = fixture({ join: pending.promise });
  try {
    const started = net.start().catch((error: unknown) => error);
    await drain();
    pending.reject(failure);
    expect(await started).toBe(failure);
    expect(await net.stop().catch((error: unknown) => error)).toBe(failure);
  } finally {
    pending.resolve(f.room);
    await f.dispose();
  }
});

test("Wire startup cannot restore started after a reentrant stop during presence announcement", async () => {
  let stopped: Promise<void> | undefined;
  const f = fixture({
    onSend(name) {
      if (name === ACT_HELLO) stopped = net.stop();
    },
  });
  try {
    await net.start();
    await required(stopped, "stop during presence announcement");
    expect(f.room.joined).toBe(false);
    expect(net.isStarted()).toBe(false);
    expect(f.leaves()).toBe(1);
  } finally {
    await f.dispose();
  }
});

test("browse failures preserve real string codes and use the existing internal-error fallback for malformed codes", async () => {
  const f = fixture();
  const list = spyOn(library, "listTree")
    .mockRejectedValueOnce({ code: "ENOENT" })
    .mockRejectedValueOnce({ code: 7 })
    .mockRejectedValueOnce(null);
  const notifications: unknown[] = [];
  try {
    await net.start({
      onLsReq(payload) {
        notifications.push(payload);
      },
    });
    for (const reqId of ["missing", "malformed-code", "unknown-error"]) {
      f.receive(ACT_LS_REQ, { v: PROTOCOL_VERSION, reqId, path: "/" });
      await drain();
    }
    const replies = f.sent
      .filter((item) => item.name === ACT_LS_RESP)
      .map((item) => {
        if (!object(item.data)) throw new Error("Browse reply is not an object");
        return item.data.error;
      });
    expect(replies).toEqual(["ENOENT", "EINTERNAL", "EINTERNAL"]);
    expect(notifications).toEqual([]);
  } finally {
    list.mockRestore();
    await f.dispose();
  }
});
