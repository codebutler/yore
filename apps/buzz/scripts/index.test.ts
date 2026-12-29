// Which of the scripts in Buzz's folder run: the starter ones and those written
// here at once, any other when the user ticks it and agrees, by its text.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { bindTestStorage } from "../../../sdk/platform/storage-test-fixture.ts";
import * as dialogs from "../../../sdk/system/dialog.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../../sdk/system/files/internal/files-binding.ts";
import * as permissions from "../../../sdk/system/scripting/internal/permissions.ts";
import { noteScriptEdited } from "../../../sdk/system/scripting/internal/script-run.ts";
import { statsText } from "./console.ts";
import { dispose, init, listScripts, reload, setEnabled } from "./index.ts";
import * as runtime from "./runtime.ts";
import { SEED_SCRIPTS } from "./seed.ts";

const DIR = "/Home/Library/buzz/Scripts";
let files: Map<string, string>;
let off: Set<unknown>;
let ran: string[];
let questions: string[];
let alerts: string[];
let saved: Record<string, "always" | "never">;
let answer: unknown;
let releases: (() => void)[];
let spies: { mockRestore(): void }[];

const on = async () => (await listScripts()).filter((s) => s.enabled).map((s) => s.name);
const start = () =>
  init({ getDisabled: () => new Set(off), saveDisabled: (set) => (off = new Set(set)) }, () => {});

beforeEach(() => {
  files = new Map([["mine.wren", "// from elsewhere"]]);
  off = new Set();
  ran = [];
  questions = [];
  alerts = [];
  saved = {};
  answer = "once";
  releases = [
    bindTestStorage(new Map()),
    bindFileSystem({
      appDataFolder: (id: string) => `/Home/Library/${id}`,
      mkdir: () => Promise.resolve(),
      list: () =>
        Promise.resolve([...files.keys()].map((name) => ({ name, path: `${DIR}/${name}` }))),
      readTexts: (paths: string[]) =>
        Promise.resolve(paths.map((path) => files.get(path.slice(DIR.length + 1)) ?? null)),
      write: (path: string, record: { body: string }) => {
        files.set(path.slice(DIR.length + 1), record.body);
        return Promise.resolve();
      },
    } as unknown as FileSystemHost),
  ];
  spies = [
    spyOn(runtime, "loadScript").mockImplementation(((_name: string, source: string) => {
      ran.push(source);
      return Promise.resolve({ loaded: Promise.resolve(0), dispose: () => Promise.resolve() });
    }) as never),
    spyOn(dialogs, "alertDialog").mockImplementation((message) => {
      alerts.push(message);
      return Promise.resolve();
    }),
    spyOn(permissions, "loadPermissions").mockImplementation(() =>
      Promise.resolve(Object.entries(saved).map(([appId, value]) => ({ appId, value }))),
    ),
    spyOn(permissions, "setPermission").mockImplementation(((
      key: string,
      value: "always" | "never",
    ) => {
      saved[key] = value;
      return Promise.resolve();
    }) as never),
    spyOn(permissions, "askPermission").mockImplementation((_title, _lead, subject) => {
      questions.push(subject);
      return Promise.resolve(answer);
    }),
  ];
});

afterEach(async () => {
  await dispose();
  for (const spy of spies) spy.mockRestore();
  for (const release of releases) release();
});

test("the starter scripts run with no question", async () => {
  files.clear();
  await start();
  expect([...ran].sort()).toEqual(Object.values(SEED_SCRIPTS).sort());
  expect([questions, statsText()]).toEqual([[], `${String(ran.length)} scripts loaded`]);
});

test("a script from elsewhere waits, and is asked about when it is ticked", async () => {
  files.set("other.wren", "// also from elsewhere");
  await start();
  expect([ran, questions]).toEqual([[], []]);
  expect(statsText()).toBe("0 scripts loaded · 2 scripts are waiting");
  expect(await on()).toEqual([]);

  answer = null;
  await setEnabled("mine.wren", true);
  expect([ran, questions, alerts]).toEqual([[], ["mine.wren"], []]);

  answer = "once";
  await setEnabled("mine.wren", true);
  expect(ran).toEqual(["// from elsewhere"]);
  expect(await on()).toEqual(["mine.wren"]);
  expect(statsText()).toBe("1 script loaded · 1 script is waiting");
  // Once lasts while Buzz runs, and no longer.
  await reload();
  expect(ran).toHaveLength(2);
  await dispose();
  await start();
  expect(ran).toHaveLength(2);
  expect(await on()).toEqual([]);
});

test("the answer follows the text, not the file name", async () => {
  answer = "always";
  await start();
  await setEnabled("mine.wren", true);
  files = new Map([
    ["mine.wren", "// another script put in its place"],
    ["renamed.wren", "// from elsewhere"],
  ]);
  await reload();
  expect(await on()).toEqual(["renamed.wren"]);
  expect(ran).toEqual(["// from elsewhere", "// from elsewhere"]);
  expect(questions).toHaveLength(1);
});

test("a script written here runs with no question", async () => {
  await noteScriptEdited("f1", "", "// from elsewhere");
  await start();
  expect([ran, questions]).toEqual([["// from elsewhere"], []]);
});

test("a saved Never is said when the script is ticked", async () => {
  answer = "never";
  await start();
  await setEnabled("mine.wren", true);
  expect(alerts).toEqual([]);
  await setEnabled("mine.wren", true);
  expect(alerts).toEqual(["You chose never to run this script. Settings ▸ Security changes that."]);
  expect([ran, questions]).toEqual([[], ["mine.wren"]]);
});

test("switched off holds for the file and for the text, and needs no new question", async () => {
  answer = "always";
  await start();
  await setEnabled("mine.wren", true);
  await setEnabled("mine.wren", false);
  expect(await on()).toEqual([]);
  files = new Map([["renamed.wren", "// from elsewhere"]]);
  expect(await on()).toEqual([]);
  await setEnabled("renamed.wren", true);
  expect(await on()).toEqual(["renamed.wren"]);
  expect(questions).toHaveLength(1);
});
