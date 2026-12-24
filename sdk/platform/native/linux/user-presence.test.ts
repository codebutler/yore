import { expect, test } from "bun:test";
import { createMemoryBus } from "./dbus/memory-bus.ts";
import { followPresence, readPresence } from "./user-presence.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = "/org/freedesktop/login1";

/** A logind that has the user in `state`; `stop` ends it. */
async function logind(state: string) {
  const buses = createMemoryBus();
  const [service, asks] = [buses.connect(), buses.connect()];
  await service.own(LOGIN);
  const stop = service.serve(`${MANAGER}/user/_1000`, [
    { name: `${LOGIN}.User`, properties: { State: { signature: "s", read: () => state } } },
  ]);
  return {
    asks,
    stop,
    set(next: string) {
      state = next;
    },
    /** What it says when a session goes. */
    tell() {
      service.emit(MANAGER, `${LOGIN}.Manager`, "SessionRemoved", {
        signature: "so",
        body: ["2", `${MANAGER}/session/_32`],
      });
    },
  };
}

test("only somebody with a session is there", async () => {
  const said: Record<string, string> = {};
  for (const state of ["active", "online", "lingering", "closing", "opening"])
    said[state] = await readPresence((await logind(state)).asks, 1000);
  expect(said).toEqual({
    active: "here",
    online: "here",
    lingering: "gone",
    closing: "gone",
    opening: "gone",
  });
});

test("a logind that does not answer says nothing, which is not that they are there", async () => {
  expect(await readPresence(createMemoryBus().connect(), 1000)).toBe("unknown");
});

test("a session that ends is heard, and told once", async () => {
  const login = await logind("active");
  const heard: string[] = [];
  await new Promise<void>((done) => {
    followPresence(login.asks, 1000, "here", (now) => {
      heard.push(now);
      done();
    });
    login.tell();
    login.set("lingering");
    login.tell();
  });
  login.set("active");
  login.tell();
  await Bun.sleep(1);
  expect(heard).toEqual(["gone"]);
});

test("a session that dies and says nothing is found out", async () => {
  const login = await logind("active");
  const heard = new Promise((done) => {
    followPresence(login.asks, 1000, "here", done, { every: 5 });
  });
  await Bun.sleep(1);
  login.set("closing");
  expect(await heard).toBe("gone");
});

test("a logind that stays away is found out too", async () => {
  const login = await logind("active");
  const heard = new Promise((done) => {
    followPresence(login.asks, 1000, "here", done, { every: 5, patience: 1 });
  });
  await Bun.sleep(1);
  login.stop();
  expect(await heard).toBe("unknown");
});

test("a logind that is away for a moment has sent nobody home", async () => {
  const login = await logind("active");
  const heard: string[] = [];
  let asked = 0;
  const call = login.asks.call.bind(login.asks);
  login.asks.call = (each) => (++asked === 2 ? Promise.reject(new Error("Timed out")) : call(each));
  const follow = followPresence(login.asks, 1000, "here", (now) => heard.push(now), {
    every: 1,
    patience: 1,
  });
  while (asked < 5) await Bun.sleep(1);
  follow();
  expect(heard).toEqual([]);
});
