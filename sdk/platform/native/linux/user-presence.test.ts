import { expect, test } from "bun:test";
import { createMemoryBus } from "./dbus/memory-bus.ts";
import { followPresence, readPresence } from "./user-presence.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = "/org/freedesktop/login1";

interface Session {
  readonly seat?: string;
  readonly kind?: string;
  readonly state?: string;
}

/** A logind that has the user in `sessions`; `stop` ends it. */
async function logind(...sessions: Session[]) {
  const buses = createMemoryBus();
  const [service, asks] = [buses.connect(), buses.connect()];
  await service.own(LOGIN);
  const path = (nth: number) => `${MANAGER}/session/_3${String(nth)}`;
  const stops = [
    service.serve(`${MANAGER}/user/_1000`, [
      {
        name: `${LOGIN}.User`,
        properties: {
          Sessions: {
            signature: "a(so)",
            read: () => sessions.map((_, i) => [String(i), path(i)]),
          },
        },
      },
    ]),
    ...sessions.map((_, i) =>
      service.serve(path(i), [
        {
          name: `${LOGIN}.Session`,
          properties: {
            Seat: {
              signature: "(so)",
              read: () => {
                const seat = sessions[i]?.seat ?? "seat0";
                return [seat, seat ? `${MANAGER}/seat/${seat}` : "/"];
              },
            },
            Class: { signature: "s", read: () => sessions[i]?.kind ?? "user" },
            State: { signature: "s", read: () => sessions[i]?.state ?? "active" },
          },
        },
      ]),
    ),
  ];
  return {
    asks,
    stop() {
      for (const stop of stops) stop();
    },
    /** Has the first session in `state`, or none at all. */
    set(state: string | null) {
      if (state) sessions[0] = { ...sessions[0], state };
      else sessions.splice(0);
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

test("only somebody at a seat of the computer is there", async () => {
  const presence = async (...sessions: Session[]) =>
    readPresence((await logind(...sessions)).asks, 1000);
  expect(await presence({})).toBe("here");
  // Another user's screen is in front of theirs.
  expect(await presence({ state: "online" })).toBe("here");
  expect(await presence()).toBe("gone");
  for (const state of ["closing", "opening"]) expect(await presence({ state })).toBe("gone");
});

test("a login from afar and cron's are nobody at the computer", async () => {
  const ssh = { seat: "" };
  const cron = { seat: "", kind: "background" };
  const read = async (...sessions: Session[]) =>
    readPresence((await logind(...sessions)).asks, 1000);
  expect(await read(ssh, cron)).toBe("gone");
  expect(await read(ssh, cron, {})).toBe("here");
});

test("a logind that does not answer says nothing, which is not that they are there", async () => {
  expect(await readPresence(createMemoryBus().connect(), 1000)).toBe("unknown");
});

test("a session that ends is heard, and told once", async () => {
  const login = await logind({});
  const heard: string[] = [];
  await new Promise<void>((done) => {
    followPresence(login.asks, 1000, "here", (now) => {
      heard.push(now);
      done();
    });
    login.tell();
    login.set(null);
    login.tell();
  });
  login.set("active");
  login.tell();
  await Bun.sleep(1);
  expect(heard).toEqual(["gone"]);
});

test("a session that dies and says nothing is found out", async () => {
  const login = await logind({});
  const heard = new Promise((done) => {
    followPresence(login.asks, 1000, "here", done, { every: 5 });
  });
  await Bun.sleep(1);
  login.set("closing");
  expect(await heard).toBe("gone");
});

test("a logind that stays away is found out too", async () => {
  const login = await logind({});
  const heard = new Promise((done) => {
    followPresence(login.asks, 1000, "here", done, { every: 5, patience: 1 });
  });
  await Bun.sleep(1);
  login.stop();
  expect(await heard).toBe("unknown");
});

test("a logind that is away for a moment has sent nobody home", async () => {
  const login = await logind({});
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
