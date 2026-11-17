// Tests for the pure VT-protocol helpers (term-protocol.js). Notification
// parsing is the trickiest part (three conventions, kitty chunking/base64), so
// it carries the bulk of the coverage. Leaf module — no DOM/IDB at import.
import { test, expect } from "bun:test";
import {
  createTerminalProtocol,
  parseSimpleNotification,
  createKittyNotifications,
  createOscScanner,
  pathFromOsc7,
  textFromOsc52,
} from "./term-protocol.ts";

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

test("OSC 9 → body-only notification", () => {
  expect(parseSimpleNotification("9", "Build finished")).toEqual({ body: "Build finished" });
});

test("OSC 9 empty payload is not a notification", () => {
  expect(parseSimpleNotification("9", "")).toBeNull();
});

test("OSC 777 notify → title + body", () => {
  expect(parseSimpleNotification("777", "notify;Backups;Done at 5pm")).toEqual({
    title: "Backups",
    body: "Done at 5pm",
  });
});

test("OSC 777 keeps semicolons in the body", () => {
  expect(parseSimpleNotification("777", "notify;T;a;b;c")).toEqual({ title: "T", body: "a;b;c" });
});

test("OSC 777 without the notify keyword is ignored", () => {
  expect(parseSimpleNotification("777", "something;else")).toBeNull();
});

test("unrelated OSC codes return null", () => {
  expect(parseSimpleNotification("7", "file:///Home")).toBeNull();
  expect(parseSimpleNotification("52", "c;abc")).toBeNull();
});

test("kitty OSC 99 single-shot (default payload type = title)", () => {
  const got = [];
  const k = createKittyNotifications((n) => got.push(n));
  k("", "Hello world");
  expect(got).toEqual([{ title: "Hello world" }]);
});

test("kitty OSC 99 base64 body", () => {
  const got = [];
  const k = createKittyNotifications((n) => got.push(n));
  k(`p=body:e=1`, b64("café ☕"));
  expect(got).toEqual([{ body: "café ☕" }]);
});

test("kitty OSC 99 separate title + body share an identifier", () => {
  const got = [];
  const k = createKittyNotifications((n) => got.push(n));
  k("i=42:p=title", "My Title");
  k("i=42:p=body", "My Body");
  // first command completes (no d=0) with just the title, second adds body.
  expect(got).toEqual([{ title: "My Title" }, { body: "My Body" }]);
});

test("kitty OSC 99 chunked body (d=0 … d=1) concatenates", () => {
  const got = [];
  const k = createKittyNotifications((n) => got.push(n));
  k("i=7:p=body:d=0", "part one ");
  expect(got).toHaveLength(0); // not done yet
  k("i=7:p=body:d=1", "part two");
  expect(got).toEqual([{ body: "part one part two" }]);
});

test("kitty OSC 99 close/empty command fires nothing", () => {
  const got = [];
  const k = createKittyNotifications((n) => got.push(n));
  k("i=9:p=?", ""); // unknown payload type, no text
  expect(got).toHaveLength(0);
});

test("kitty notifications don't bleed across identifiers", () => {
  const got = [];
  const k = createKittyNotifications((n) => got.push(n));
  k("i=a:p=body:d=0", "A");
  k("i=b:p=body", "B"); // different id completes independently
  k("i=a:p=body:d=1", "A2");
  expect(got).toEqual([{ body: "B" }, { body: "AA2" }]);
});

// ── createOscScanner bell discrimination ────────────────────────────────────
// The BEL that *terminates* an OSC must not ring the bell; only a bare BEL in
// the output stream is audible. (Regression: the shell's per-prompt OSC 0/7
// title+cwd reports made the terminal beep+flash the moment it opened.)
const bytes = (s: string) => new TextEncoder().encode(s);

test("BEL terminating an OSC does not ring the bell", () => {
  const oscs = [];
  let bells = 0;
  const scan = createOscScanner(
    (code, payload) => oscs.push([code, payload]),
    () => bells++,
  );
  scan(bytes("\x1b]0;~/projects\x07\x1b]7;file:///Home\x07"));
  expect(oscs).toEqual([
    ["0", "~/projects"],
    ["7", "file:///Home"],
  ]);
  expect(bells).toBe(0);
});

test("bare BEL rings the bell, once per BEL", () => {
  let bells = 0;
  const scan = createOscScanner(
    () => {},
    () => bells++,
  );
  scan(bytes("before\x07after\x07"));
  expect(bells).toBe(2);
});

test("bell discrimination holds across chunk splits mid-OSC", () => {
  const oscs = [];
  let bells = 0;
  const scan = createOscScanner(
    (code, payload) => oscs.push([code, payload]),
    () => bells++,
  );
  scan(bytes("\x1b]0;tit"));
  scan(bytes("le\x07\x07")); // first BEL ends the OSC, second is a real bell
  expect(oscs).toEqual([["0", "title"]]);
  expect(bells).toBe(1);
});

test("scanner reports the terminator (BEL vs ST) and semicolon-less OSCs", () => {
  const oscs = [];
  const scan = createOscScanner((code, payload, term) => oscs.push([code, payload, term]));
  scan(bytes("\x1b]11;?\x07\x1b]10;?\x1b\\\x1b]104\x07"));
  expect(oscs).toEqual([
    ["11", "?", "\x07"],
    ["10", "?", "\x1b\\"],
    ["104", "", "\x07"], // bare OSC 104 (reset whole palette) still delivered
  ]);
});

test("ST-terminated OSC plus bare BEL", () => {
  const oscs = [];
  let bells = 0;
  const scan = createOscScanner(
    (code, payload) => oscs.push([code, payload]),
    () => bells++,
  );
  scan(bytes("\x1b]2;hi\x1b\\\x07"));
  expect(oscs).toEqual([["2", "hi"]]);
  expect(bells).toBe(1);
});

test("scanner without an onBell callback ignores bare BEL", () => {
  const oscs = [];
  const scan = createOscScanner((code, payload) => oscs.push([code, payload]));
  scan(bytes("\x07\x1b]0;t\x07"));
  expect(oscs).toEqual([["0", "t"]]);
});

// guard the untouched helpers still behave (no regression from the edit)
test("pathFromOsc7 unwraps a file URL", () => {
  expect(pathFromOsc7("file://host/Home/Docs")).toBe("/Home/Docs");
});

test("textFromOsc52 decodes set, refuses read query", () => {
  expect(textFromOsc52(`c;${b64("hi")}`)).toBe("hi");
  expect(textFromOsc52("c;?")).toBeNull();
});

test("terminal notification and bell callbacks retain their event receiver", () => {
  const seen: string[] = [];
  const events = {
    title() {},
    cwd() {},
    clipboard() {},
    prompt: () => null,
    notify() {
      expect(this).toBe(events);
      seen.push("notify");
    },
    bell() {
      expect(this).toBe(events);
      seen.push("bell");
    },
  };
  const protocol = createTerminalProtocol(events);
  const bell = protocol.bell;
  bell();
  protocol.osc("99", "i=receiver;hello");
  expect(seen).toEqual(["bell", "notify"]);
});
