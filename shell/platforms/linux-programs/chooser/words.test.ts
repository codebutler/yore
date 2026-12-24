import { expect, test } from "bun:test";
import type { NearbyKind, NearbyThing } from "../../../../sdk/system/nearby.ts";
import { nextAsk } from "./asks.ts";
import {
  firstOf,
  iconOf,
  isKind,
  isUsed,
  kindOf,
  nothingOf,
  offersOf,
  propertiesOf,
  signOf,
  statusOf,
  switchOnOf,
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

test("a row says where its thing stands, and whether it is the one in use", () => {
  const wifi = (more: Partial<NearbyThing>) => [
    statusOf("wifi", thing(more)),
    iconOf(thing(more)),
    isUsed("wifi", thing(more)),
  ];
  expect(wifi({})).toEqual(["Open", "px-wifi", false]);
  expect(wifi({ secure: true, state: "needs-password" })).toEqual(["Secured", "px-lock", false]);
  expect(wifi({ secure: true, known: true, state: "used-before" })[0]).toBe("Saved");
  expect(wifi({ secure: true, state: "connected" })).toEqual(["Connected", "px-lock", true]);
  expect(wifi({ state: "needs-password", question: password })[0]).toBe("Needs a password");
  expect(wifi({ state: "refused", question: password })[0]).toBe("Wrong password");
  expect(wifi({ state: "refused", why: "No." })[0]).toBe("Did not connect");
  expect(wifi({ known: true, state: "out-of-reach" })[0]).toBe("Out of range");
  // Of the sound outputs, all connected, one is in use.
  const buds = thing({ what: "headphones", state: "connected" });
  expect([statusOf("sound", buds), isUsed("sound", buds)]).toEqual(["Connected", false]);
  expect(isUsed("sound", { ...buds, inUse: true })).toBe(true);
  expect(isUsed("input", buds)).toBe(true);
  expect(statusOf("sound", { ...buds, state: "new" })).toBe("New");
  expect(statusOf("sound", { ...buds, known: true, state: "used-before" })).toBe("Not connected");
});

test("each kind has its own verbs", () => {
  expect(verbsOf("wifi", null).connect).toBe("Join");
  expect(verbsOf("sound", null).connect).toBe("Use");
  expect(verbsOf("input", null)).toEqual({
    connect: "Connect",
    disconnect: "Disconnect",
    forget: "Forget",
  });
  expect(verbsOf("printer", thing({ state: "new" })).connect).toBe("Add");
  expect(verbsOf("printer", thing({ state: "connected" }))).toEqual({
    connect: "Make Default",
    disconnect: "",
    forget: "Remove",
  });
});

test("an empty list says why it is", () => {
  expect(nothingOf(null)).toBe("No Wi-Fi, Bluetooth or printers");
  expect(nothingOf(kind({ radio: { on: false } }))).toBe("Wi-Fi is off");
  expect(nothingOf(kind({ id: "input", radio: { on: false } }))).toBe("Bluetooth is off");
  expect(nothingOf(kind({}))).toBe("Looking for networks…");
  const printer = { id: "printer", radio: null } as const;
  expect(nothingOf(kind({ ...printer, isOff: true }))).toBe("Printing is off");
  expect(nothingOf(kind({ ...printer, why: "Avahi does not run." }))).toBe("Avahi does not run.");
  expect(nothingOf(kind({ id: "computer", radio: null, isOff: true }))).toBe("No computers");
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

test("a printer says what it needs", () => {
  const printer = (more: Partial<NearbyThing>) =>
    statusOf("printer", thing({ what: "printer", state: "connected", signal: null, ...more }));
  expect([
    printer({ inUse: true }),
    printer({ trouble: "It is out of paper." }),
    printer({ state: "out-of-reach" }),
    printer({ state: "new" }),
    printer({ state: "new", trouble: "It needs its maker’s driver." }),
    printer({ state: "refused", why: "No." }),
  ]).toEqual([
    "Ready",
    "It is out of paper",
    "Not connected",
    "New",
    "It needs its maker’s driver",
    "Did not answer",
  ]);
});

test("a computer's row says what it is, and warns of one that only has a known one's name", () => {
  const ada = { id: "abcd".repeat(16), what: "computer", about: "Yore", signal: null } as const;
  const sign = (more: Partial<NearbyThing>) => signOf("computer", thing({ ...ada, ...more }));
  const offers = { shell: "k", files: "/f" };
  expect(kindOf(thing(ada))).toBe("Yore");
  expect(sign({ offers })).toBeNull();
  expect(sign({ known: true, offers })).toEqual({ icon: "px-check", says: "Known" });
  expect(sign({ trouble: "Not the “Ada” you know", offers })).toEqual({
    icon: "px-warning-diamond",
    says: "Not the “Ada” you know",
    warns: true,
  });
  expect(sign({ trouble: "Needs a newer Yore" })).toEqual({
    icon: "px-cancel",
    says: "Needs a newer Yore",
  });
  const server = thing({ ...ada, what: "server", about: "SSH", offers: { files: "sftp://nas" } });
  expect(kindOf(server)).toBe("SSH");
  expect(firstOf(server)).toBe("files");
  // A shell is typed into: never opened in passing.
  expect(firstOf(thing({ ...ada, offers: { shell: "k" } }))).toBeNull();
  // One that only has a known one's name is asked about first, not passed over.
  expect(firstOf(thing({ ...ada, trouble: "Not the “Ada” you know", offers }))).toBe("files");
  expect(offersOf(thing({ ...ada, offers }))).toEqual(["shell", "files"]);
  expect(switchOnOf("computer").verb).toBe("Connect to YoreNet…");
});

test("the properties say the rest of a thing, and nothing it does not say", () => {
  const labels = (rows: ReturnType<typeof propertiesOf>) => rows.map(([label]) => label);
  expect(propertiesOf("wifi", thing({ secure: true, signal: 80, known: true }))).toEqual([
    ["Status", "Saved"],
    ["Security", "Password"],
    ["Signal", { icon: "px-cellular-signal-3", says: "Strong" }],
  ]);
  const buds = thing({
    id: "38:18",
    what: "headphones",
    state: "connected",
    alsoTypes: true,
    signal: null,
    battery: 80,
  });
  expect(propertiesOf("sound", buds)).toEqual([
    ["Kind", "Headphones, keyboard"],
    ["Status", "Connected"],
    ["Connection", "Bluetooth"],
    ["Address", "38:18"],
    ["Battery", { icon: "px-battery-full", says: "80%" }],
  ]);
  const wired = { ...buds, battery: null, wired: true };
  expect(labels(propertiesOf("sound", wired))).toEqual(["Kind", "Status", "Connection"]);
  const ada = thing({
    id: "abcd".repeat(16),
    what: "computer",
    signal: null,
    offers: { shell: "k", files: "/f" },
  });
  expect(propertiesOf("computer", ada)).toEqual([
    ["Kind", "Yore"],
    ["Status", "New"],
    ["Key", "abcd abcd abcd abcd"],
    ["Offers", "Shell, Files"],
  ]);
});

test("one thing is asked at a time, and goes on while it is the same", () => {
  const typing = (typed: number) =>
    kind({
      id: "input",
      things: [thing({ id: "k", question: { kind: "type-there", code: "12", typed } })],
    });
  const wifi = (more: Partial<NearbyThing>) => kind({ things: [thing(more)] });
  expect(nextAsk([wifi({}), kind({ id: "input" })], "")).toBeNull();
  const first = nextAsk([wifi({}), typing(0)], "");
  expect([first?.kind, first?.thing.id]).toEqual(["input", "k"]);
  const key = first?.key ?? "";
  // A digit more, and a network that comes before it in the list.
  const next = nextAsk([wifi({ question: password }), typing(1)], key);
  expect(next?.key).toBe(key);
  expect(next?.thing.question).toEqual({ kind: "type-there", code: "12", typed: 1 });
  // It is over: now the network, and again once its password was wrong.
  const asks = nextAsk([wifi({ question: password })], key);
  expect(asks?.kind).toBe("wifi");
  const again = nextAsk([wifi({ question: password, why: "Wrong." })], asks?.key ?? "");
  expect(again?.key).not.toBe(asks?.key);
});
