import { expect, test } from "bun:test";
import type { NearbyKind, NearbyThing } from "../../../../sdk/system/nearby.ts";
import {
  detailOf,
  firstOf,
  isKind,
  labelOf,
  markOf,
  nothingOf,
  offersOf,
  statusOf,
  verbsOf,
} from "./words.ts";

const thing = (more: Partial<NearbyThing>): NearbyThing => ({
  id: "a",
  label: "Home",
  what: "network",
  state: "new",
  known: false,
  secure: false,
  alsoTypes: false,
  inUse: false,
  wired: false,
  builtIn: false,
  about: "",
  trouble: null,
  offers: {},
  signal: 50,
  battery: null,
  question: null,
  why: null,
  can: ["connect"],
  ...more,
});
const kind = (more: Partial<NearbyKind>): NearbyKind => ({
  id: "wifi",
  radio: { on: true },
  why: null,
  isOff: false,
  things: [],
  ...more,
});
const password = { kind: "password" } as const;

test("a row says where its thing stands, and marks the one in use", () => {
  const wifi = (more: Partial<NearbyThing>) => [
    detailOf("wifi", thing(more)),
    markOf("wifi", thing(more)),
  ];
  expect(wifi({})).toEqual(["Open to anyone", "px-wifi"]);
  expect(wifi({ secure: true, state: "used-before" })).toEqual(["Used before", "px-lock"]);
  expect(wifi({ secure: true, state: "connected" })).toEqual(["Connected", "px-check"]);
  expect(wifi({ state: "refused", question: password })[0]).toBe("Wrong password");
  expect(wifi({ state: "refused", why: "No." })[0]).toBe("Did not connect");
  // Of the sound outputs, all connected, one is in use.
  const buds = thing({ what: "headphones", state: "connected" });
  expect([detailOf("sound", buds), markOf("sound", buds)]).toEqual(["Connected", "px-headphone"]);
  const inUse = { ...buds, inUse: true, alsoTypes: true };
  expect([detailOf("sound", inUse), markOf("sound", inUse)]).toEqual([
    "In use, can also type",
    "px-check",
  ]);
  expect(verbsOf("sound", buds).connect).toBe("Play Through It");
  expect(verbsOf("sound", null).connect).toBe("Connect");
});

test("the line at the bottom is about what is asked, also of a thing that is not picked", () => {
  const asks = thing({
    id: "b",
    label: "Travel",
    question: { kind: "type-there", code: "1", typed: 0 },
  });
  const one = thing({});
  const input = kind({ id: "input", things: [one, asks] });
  expect(statusOf(input, one)).toBe("Waiting for the code on Travel");
  expect(statusOf(kind({ things: [one] }), one)).toBe("Looking for networks… 1 found");
  expect(statusOf(kind({ radio: { on: false } }), null)).toBe("Wi-Fi is off");
  expect(statusOf(kind({ why: "It stays off." }), one)).toBe("It stays off.");
  // Two plugged-in outputs, and no radio to find more with.
  expect(statusOf(kind({ id: "sound", radio: null, things: [one] }), one)).toBe("");
});

test("an empty list says how to fill it", () => {
  expect(nothingOf(kind({ radio: { on: false } }))).toEqual([
    "Wi-Fi is off.",
    "Tick Use Wi-Fi to look for networks.",
  ]);
  expect(nothingOf(kind({ id: "input" }))[1]).toContain("hold its button");
});

test("only the kinds there are can be asked for", () => {
  expect(["wifi", "sound", "input", "toString", ""].map(isKind)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ]);
});

test("a printer says what it needs, and what it is to the user", () => {
  const printer = (more: Partial<NearbyThing>) =>
    detailOf("printer", thing({ what: "printer", state: "connected", signal: null, ...more }));
  expect([
    printer({ inUse: true }),
    printer({}),
    printer({ inUse: true, trouble: "It is out of paper." }),
    printer({ state: "out-of-reach" }),
    printer({ state: "new" }),
    printer({ state: "new", trouble: "It prints only with a driver of its maker." }),
  ]).toEqual(["Default", "Ready", "Needs you", "Not there", "New", "Needs a driver"]);
  expect(verbsOf("printer", thing({ state: "new" })).connect).toBe("Add");
  expect(
    statusOf(kind({ id: "printer", radio: null, things: [thing({ state: "new" })] }), null),
  ).toBe("Looking for printers… 1 new");
  expect(nothingOf(kind({ id: "printer", radio: null, why: "Avahi does not run." }))[1]).toBe(
    "Avahi does not run.",
  );
});

test("a computer's row says what it is, or why it cannot be used", () => {
  const ada = { id: "a".repeat(64), what: "computer", about: "Yore", signal: null } as const;
  expect(detailOf("computer", thing(ada))).toBe("aaaaaaaaaaaa… · Yore");
  expect(detailOf("computer", thing({ ...ada, trouble: "Unverified" }))).toBe(
    "aaaaaaaaaaaa… · Unverified",
  );
  // No name pushes the key out of the row.
  expect(labelOf(thing({ ...ada, label: "a".repeat(64) }))).toBe(`${"a".repeat(23)}…`);
  const server = thing({ ...ada, what: "server", about: "SSH", offers: { files: "sftp://nas" } });
  expect(detailOf("computer", server)).toBe("SSH");
  expect(firstOf(server)).toEqual(["files", "sftp://nas"]);
  // A shell is typed into: never opened in passing.
  expect(firstOf(thing({ ...ada, offers: { shell: "k" } }))).toBeNull();
  expect(firstOf(thing({ ...ada, trouble: "Not Ada", offers: { files: "/f" } }))).toBeNull();
  expect(offersOf(thing({ ...ada, offers: { shell: "k", files: "/f" } }))).toEqual([
    ["files", "/f"],
    ["shell", "k"],
  ]);
  expect(statusOf(kind({ id: "computer", radio: null, isOff: true }), null)).toBe(
    "YoreNet is not connected",
  );
});
