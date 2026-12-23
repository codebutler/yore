import { expect, test } from "bun:test";
import type { DBusCall, DBusConnection } from "./dbus/connection.ts";
import { Variant } from "./dbus/wire.ts";
import { choiceIn, localesIn, readAssignments, systemLocale, withChoice } from "./locale.ts";

const GERMAN = "de_DE.UTF-8";
const ENGLISH = "en_US.UTF-8";

test("formats that are the language's own are not said twice", () => {
  const now = readAssignments([`LANG=${ENGLISH}`, "LC_COLLATE=C", `LC_MESSAGES=${ENGLISH}`]);
  const mixed = withChoice(now, { language: ENGLISH, formats: GERMAN });
  expect(mixed).toContain(`LC_TIME=${GERMAN}`);
  expect(mixed).toContain("LC_COLLATE=C");
  expect(choiceIn(readAssignments(mixed))).toEqual({ language: ENGLISH, formats: GERMAN });
  expect(withChoice(readAssignments(mixed), { language: GERMAN, formats: GERMAN })).toEqual([
    `LANG=${GERMAN}`,
    "LC_COLLATE=C",
  ]);
});

test("a computer that says nothing has the C library's", () => {
  expect(choiceIn(new Map())).toEqual({ language: "C.UTF-8", formats: "C.UTF-8" });
});

test("what is there and what can be made, each once and all in UTF-8", () => {
  const there = "C\nC.utf8\nPOSIX\nde_DE\nde_DE.iso88591\nde_DE.utf8\n";
  expect(localesIn(there)).toEqual([GERMAN]);
  const supported =
    "C.UTF-8 UTF-8\nde_DE.UTF-8 UTF-8\nde_DE ISO-8859-1\naz_IR UTF-8\nsr_RS.UTF-8@latin UTF-8\nca_ES@valencia UTF-8\n";
  expect(localesIn(there, supported)).toEqual([
    "az_IR.UTF-8",
    "ca_ES.UTF-8@valencia",
    GERMAN,
    "sr_RS.UTF-8@latin",
  ]);
});

test("a choice waits for the next login until this one has it", async () => {
  const calls: DBusCall[] = [];
  const bus = {
    subscribe: () => () => {},
    call(call: DBusCall) {
      calls.push(call);
      return Promise.resolve([new Map([["Locale", new Variant("as", [`LANG=${GERMAN}`])]])]);
    },
  } as unknown as DBusConnection;
  const heard: (boolean | undefined)[] = [];
  for (const LANG of [ENGLISH, "de_DE.utf8"])
    await new Promise<void>((resolve) => {
      systemLocale(() => Promise.resolve(bus), { LANG }).follow((now) => {
        heard.push(now?.fromNextLogin);
        resolve();
      });
    });
  expect(heard).toEqual([true, false]);
});
