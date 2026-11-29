import { expect, test } from "bun:test";
import { required } from "../../sdk/std/testing/required.ts";
import { createBuzzStore, type BuzzRoom, type BuzzRoomFactory, type BuzzStore } from "./store.ts";

type History = Awaited<ReturnType<BuzzRoom["history"]>>;
function roomFixture(
  options: {
    history?: () => Promise<History>;
    leave?: () => Promise<void>;
  } = {},
) {
  const events: {
    history?: Parameters<BuzzRoom["onHistory"]>[0];
    kicked?: Parameters<BuzzRoom["onKicked"]>[0];
    message?: Parameters<BuzzRoom["onMessage"]>[0];
    topic?: Parameters<BuzzRoom["onTopic"]>[0];
  } = {};
  const calls: string[] = [];
  const receivers: unknown[] = [];
  const room: BuzzRoom = {
    topic: "",
    history(limit) {
      calls.push(`history:${String(limit)}`);
      receivers.push(this);
      return options.history?.() ?? Promise.resolve([]);
    },
    leave() {
      calls.push("leave");
      receivers.push(this);
      return options.leave?.() ?? Promise.resolve();
    },
    onMessage(fn) {
      events.message = fn;
    },
    onJoin() {},
    onLeave() {},
    onMembersChange() {
      return () => {};
    },
    onTopic(fn) {
      events.topic = fn;
    },
    onHistory(fn) {
      events.history = fn;
    },
    onKicked(fn) {
      events.kicked = fn;
    },
    members() {
      return [];
    },
    send() {
      return Promise.resolve();
    },
    isOp() {
      return false;
    },
    kick() {
      return Promise.resolve(false);
    },
    setTopic() {
      return Promise.resolve(false);
    },
  };
  return { room, events, calls, receivers };
}
const line: History[number] = {
  msgId: "late",
  from: "peer",
  screenName: "Peer",
  text: "late line",
  action: false,
  style: null,
  ts: 23,
  fromSelf: false,
  local: false,
};
const tick = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function watched(completion: Promise<unknown>) {
  let finished = false;
  const result = completion.then(
    (value) => {
      finished = true;
      return { value };
    },
    (error: unknown) => {
      finished = true;
      return { error };
    },
  );
  return { result, finished: () => finished };
}

test("Buzz revoke publishes one reentrant receipt and launches all leaves eagerly", async () => {
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  let nested: Promise<void> | undefined;
  let store: BuzzStore;
  const order: string[] = [];
  const a = roomFixture({
    leave: () => {
      order.push("a");
      nested = store.revokeAll();
      return first.promise;
    },
  });
  const b = roomFixture({
    leave: () => {
      order.push("b");
      return second.promise;
    },
  });
  const factories: unknown[] = [];
  const joinRoom: BuzzRoomFactory = function (this: unknown, slug, options) {
    factories.push([this, slug, options]);
    return Promise.resolve(slug === "a" ? a.room : b.room);
  };
  store = createBuzzStore({ joinRoom });
  await store.openRoom("a", "secret");
  await store.openRoom("b", null);
  const receipt = store.revokeAll();
  expect(nested).toBe(receipt);
  expect(store.revokeAll()).toBe(receipt);
  expect(order).toEqual(["a", "b"]);
  expect(store.hasRoom("a")).toBe(false);
  expect(store.hasRoom("b")).toBe(false);
  expect(factories).toEqual([
    [undefined, "a", { password: "secret" }],
    [undefined, "b", {}],
  ]);
  expect(a.receivers).toEqual([a.room, a.room]);
  const pending = watched(receipt);
  first.resolve(undefined);
  await tick();
  expect(pending.finished()).toBe(false);
  second.resolve(undefined);
  expect(await pending.result).toEqual({ value: undefined });
});

test("Buzz revoke waits for late startup to retire its exact joined room", async () => {
  const joining = Promise.withResolvers<BuzzRoom>();
  const leaving = Promise.withResolvers<undefined>();
  const old = roomFixture({ leave: () => leaving.promise });
  const store = createBuzzStore({ joinRoom: () => joining.promise });
  const startup = watched(store.openRoom("late", null));
  const retirement = watched(store.revokeAll());
  joining.resolve(old.room);
  await tick();
  expect(old.calls).toEqual(["leave"]);
  expect(store.hasRoom("late")).toBe(false);
  expect(startup.finished()).toBe(false);
  expect(retirement.finished()).toBe(false);
  leaving.resolve(undefined);
  const result = await startup.result;
  expect("value" in result && result.value).toMatchObject({ slug: "late", room: null });
  expect(await retirement.result).toEqual({ value: undefined });
});

test("Buzz joins caller-owned close failures without reporting them again", async () => {
  const leaving = Promise.withResolvers<undefined>();
  const fixture = roomFixture({ leave: () => leaving.promise });
  const store = createBuzzStore({ joinRoom: () => Promise.resolve(fixture.room) });
  await store.openRoom("room", null);
  const closing = watched(store.closeRoom("room"));
  const retirement = watched(store.revokeAll());
  await tick();
  expect(retirement.finished()).toBe(false);
  const failure = new Error("caller-owned leave failed");
  leaving.reject(failure);
  expect(await closing.result).toEqual({ error: failure });
  expect(await retirement.result).toEqual({ value: undefined });
  expect(fixture.calls).toEqual(["history:200", "leave"]);
});

test("Buzz joins caller-owned startup rejection without reporting it again", async () => {
  const joining = Promise.withResolvers<BuzzRoom>();
  const store = createBuzzStore({ joinRoom: () => joining.promise });
  const opening = watched(store.openRoom("room", null));
  const retirement = watched(store.revokeAll());
  const failure = new Error("caller-owned join failed");
  joining.reject(failure);
  expect(await opening.result).toEqual({ error: failure });
  expect(await retirement.result).toEqual({ value: undefined });
});

test("Buzz retains ignored kicked cleanup after map deletion and ignores late history", async () => {
  const history = Promise.withResolvers<History>();
  const leaving = Promise.withResolvers<undefined>();
  let loading = false;
  const fixture = roomFixture({
    history: () => (loading ? history.promise : Promise.resolve([])),
    leave: () => leaving.promise,
  });
  const store = createBuzzStore({ joinRoom: () => Promise.resolve(fixture.room) });
  const convo = await store.openRoom("room", null);
  loading = true;
  required(fixture.events.history, "The room installed history notifications")();
  required(
    fixture.events.kicked,
    "The room installed kick notifications",
  )({ target: "me", signer: "owner", reason: "bye" });
  expect(store.hasRoom("room")).toBe(false);
  const retirement = watched(store.revokeAll());
  history.resolve([line]);
  await tick();
  expect(convo.messages.get()).toEqual([]);
  expect(retirement.finished()).toBe(false);
  const failure = new Error("ignored kicked leave failed");
  leaving.reject(failure);
  expect(await retirement.result).toEqual({ error: failure });
});

test("Buzz owns ignored history failure and starts a clean generation after revocation", async () => {
  const history = Promise.withResolvers<History>();
  let loading = false;
  const old = roomFixture({ history: () => (loading ? history.promise : Promise.resolve([])) });
  const next = roomFixture();
  let current = old;
  const store = createBuzzStore({ joinRoom: () => Promise.resolve(current.room) });
  const oldConvo = await store.openRoom("room", null);
  loading = true;
  required(old.events.history, "The room installed history notifications")();
  const failure = new Error("ignored history failed");
  history.reject(failure);
  expect(await watched(store.revokeAll()).result).toEqual({ error: failure });
  current = next;
  const convo = await store.openRoom("room", null);
  expect(convo.room).toBe(next.room);
  required(
    old.events.kicked,
    "The old room installed kick notifications",
  )({ target: "me", signer: "owner", reason: "stale" });
  required(
    old.events.topic,
    "The old room installed topic notifications",
  )({ text: "stale", setter: null });
  required(old.events.message, "The old room installed message notifications")(line);
  expect(store.hasRoom("room")).toBe(true);
  expect(convo.topic.get()).toBe("");
  expect(convo.messages.get()).toEqual([]);
  expect(oldConvo.messages.get()).toEqual([]);
  expect(next.calls).toEqual(["history:200"]);
  await store.revokeAll();
});

test("closing a pending Buzz join leaves its eventual exact room without recreating the conversation", async () => {
  const joining = Promise.withResolvers<BuzzRoom>();
  const leaving = Promise.withResolvers<undefined>();
  const fixture = roomFixture({ leave: () => leaving.promise });
  const store = createBuzzStore({ joinRoom: () => joining.promise });
  const opening = watched(store.openRoom("room", null));
  await store.closeRoom("room");
  const retirement = watched(store.revokeAll());
  joining.resolve(fixture.room);
  await tick();
  expect(store.hasRoom("room")).toBe(false);
  expect(fixture.calls).toEqual(["leave"]);
  expect(retirement.finished()).toBe(false);
  const failure = new Error("late caller-owned cleanup failed");
  leaving.reject(failure);
  expect(await opening.result).toEqual({ error: failure });
  expect(await retirement.result).toEqual({ value: undefined });
});

test("an exact old Buzz conversation close never closes its same-name replacement", async () => {
  const old = roomFixture();
  const next = roomFixture();
  let current = old;
  const store = createBuzzStore({ joinRoom: () => Promise.resolve(current.room) });
  const previous = await store.openRoom("room", null);
  await store.closeRoom("room");
  current = next;
  const replacement = await store.openRoom("room", null);
  await store.closeRoom("room", previous);
  await store.closeRoom("room", undefined);
  await store.closeRoom("room", null);
  expect(store.hasRoom("room")).toBe(true);
  expect(store.roomConvo("room")).toBe(replacement);
  expect(old.calls).toEqual(["history:200", "leave"]);
  expect(next.calls).toEqual(["history:200"]);
  await store.revokeAll();
});

test("Buzz background cleanup rejection waits for every other admitted leave", async () => {
  const first = Promise.withResolvers<undefined>();
  const second = Promise.withResolvers<undefined>();
  const a = roomFixture({ leave: () => first.promise });
  const b = roomFixture({ leave: () => second.promise });
  const store = createBuzzStore({
    joinRoom: (slug) => Promise.resolve(slug === "a" ? a.room : b.room),
  });
  await store.openRoom("a", null);
  await store.openRoom("b", null);
  const retirement = watched(store.revokeAll());
  const failure = new Error("first leave failed");
  first.reject(failure);
  await tick();
  expect(retirement.finished()).toBe(false);
  second.resolve(undefined);
  expect(await retirement.result).toEqual({ error: failure });
});

test("a stale window close does not report revoke-owned cleanup a second time", async () => {
  const leaving = Promise.withResolvers<undefined>();
  const fixture = roomFixture({ leave: () => leaving.promise });
  const store = createBuzzStore({ joinRoom: () => Promise.resolve(fixture.room) });
  const convo = await store.openRoom("room", null);
  const retirement = watched(store.revokeAll());
  await store.closeRoom("room", convo);
  const failure = new Error("revoke owns this leave failure");
  leaving.reject(failure);
  expect(await retirement.result).toEqual({ error: failure });
  expect(fixture.calls).toEqual(["history:200", "leave"]);
});
