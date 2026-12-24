import { expect, test } from "bun:test";
import { closeSync, fstatSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryBus } from "../../../sdk/platform/native/linux/dbus/memory-bus.ts";
import { properties } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import {
  Variant,
  type DBusMessage,
  type DBusValue,
} from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { PrintChoice } from "../../../sdk/platform/printing.ts";
import type { PrintAnswer, PrintRequest } from "../linux-programs/print-dialog/index.ts";
import { givenDocument, paperOf, printPortal } from "./print-portal.ts";

const CHOICE: PrintChoice = {
  printer: "laser",
  copies: 2,
  pages: [
    { first: 1, last: 3 },
    { first: 5, last: 5 },
  ],
  paper: "iso_a4_210x297mm",
  orientation: "landscape",
  twoSided: "long-edge",
  color: false,
};
const words = (held: Record<string, string>) =>
  new Map(Object.entries(held).map(([key, value]) => [key, new Variant("s", value)]));

/** A portal, and the program "org.x.Editor" that prints; `answer` is the user. */
function setUp(
  answer: PrintAnswer | null,
  user: (closed: AbortSignal) => Promise<PrintAnswer | null> = () => Promise.resolve(answer),
) {
  const asked: PrintRequest[] = [];
  const log: unknown[] = [];
  /** Files that are there. */
  const there = new Set<string>();
  const memory = createMemoryBus();
  const bus = memory.connect();
  void bus.own("org.example.Portal");
  const { interfaces } = printPortal(bus, {
    ask(request, _asker, closed) {
      asked.push(request);
      return user(closed);
    },
    nameOf: (app) => (app === "org.x.Editor" ? "Editor" : "Another program"),
    printing: () => ({
      print(pdf, title, choice, options) {
        log.push(["print", new TextDecoder().decode(pdf), title, choice, options]);
        return Promise.resolve();
      },
    }),
    exists: (path) => Promise.resolve(there.has(path)),
    save(path, pdf) {
      log.push(["save", path, new TextDecoder().decode(pdf)]);
      return Promise.resolve();
    },
    failed(title, why) {
      log.push(["failed", title, why]);
    },
  });
  const methods = interfaces[0]?.methods ?? {};
  const prepare = async (settings = {}, setup: ReadonlyMap<string, Variant> = new Map()) => {
    const [code, results] =
      (await methods["PreparePrint"]?.call(
        ["/r/1", "org.x.Editor", "", "Print", words(settings), setup, new Map()],
        {} as DBusMessage,
      )) ?? [];
    return { code, results: properties(results) };
  };
  const print = async (text: string, token?: DBusValue, app = "org.x.Editor", handle = "/r/2") => {
    const folder = mkdtempSync(join(tmpdir(), "print-"));
    writeFileSync(join(folder, "a"), text);
    const file = openSync(join(folder, "a"), "r");
    const options = new Map(token === undefined ? [] : [["token", new Variant("u", token)]]);
    const files = [file];
    try {
      const [code] =
        (await methods["Print"]?.call([handle, app, "", "Print", 0, options], {
          files,
        } as unknown as DBusMessage)) ?? [];
      return code;
    } finally {
      // As the connection does with what is left.
      for (const each of files) closeSync(each);
      rmSync(folder, { recursive: true });
    }
  };
  /** Takes the document's request back. */
  const close = () =>
    memory.connect().call({
      destination: "org.example.Portal",
      path: "/r/2",
      interface: "org.freedesktop.impl.portal.Request",
      member: "Close",
    });
  return { asked, log, there, prepare, print, close };
}

test("a program makes its pages for what the user chose, and they are printed so", async () => {
  const { asked, log, prepare, print } = setUp({ choice: CHOICE, path: null });
  const { code, results } = await prepare(
    { "output-basename": "Letter", orientation: "portrait" },
    new Map<string, Variant>([
      ["Name", new Variant("s", "iso_a5")],
      ["Orientation", new Variant("s", "reverse-landscape")],
      ["MarginTop", new Variant("d", 20)],
    ]),
  );
  expect(code).toBe(0);
  expect(asked).toEqual([
    {
      id: "/r/1",
      name: "Letter",
      isMade: false,
      orientation: "landscape",
      paper: "iso_a5_148x210mm",
    },
  ]);
  expect(properties(results["settings"])).toEqual({
    orientation: "landscape",
    "paper-format": "iso_a4_210x297mm",
    "paper-width": "210",
    "paper-height": "297",
    "n-copies": "2",
    collate: "true",
    "use-color": "false",
    duplex: "horizontal",
    "print-pages": "ranges",
    "page-ranges": "0-2,4",
    "output-file-format": "pdf",
  });
  expect(properties(results["page-setup"])).toEqual({
    Name: "iso_a4_210x297mm",
    DisplayName: "A4",
    Width: 210,
    Height: 297,
    MarginTop: 20,
    MarginBottom: 6.35,
    MarginLeft: 6.35,
    MarginRight: 6.35,
    Orientation: "landscape",
  });
  expect(await print("%PDF-1.7 pages", results["token"])).toBe(0);
  // The program left out the other pages itself.
  expect(log).toEqual([
    ["print", "%PDF-1.7 pages", "Letter", { ...CHOICE, pages: null }, { fits: false }],
  ]);
  expect(asked).toHaveLength(1);
});

test("an answer is for one document of the program that asked", async () => {
  const { asked, prepare, print } = setUp({ choice: CHOICE, path: null });
  const { results } = await prepare();
  await print("%PDF-1", results["token"], "org.x.Other");
  expect(asked).toHaveLength(2);
  await print("%PDF-1", results["token"]);
  expect(asked).toHaveLength(2);
  await print("%PDF-1", results["token"]);
  expect(asked).toHaveLength(3);
});

test("a document that is there is asked about, and the printer picks its pages", async () => {
  const { asked, log, print } = setUp({ choice: CHOICE, path: null });
  expect(await print("%PDF-1")).toBe(0);
  expect(asked).toEqual([{ id: "/r/2", name: "Document from Editor", isMade: true }]);
  expect(log).toEqual([["print", "%PDF-1", "Document from Editor", CHOICE, { fits: true }]]);
  const off = setUp(null);
  expect(await off.print("%PDF-1")).toBe(1);
  expect(off.log).toEqual([]);
  expect((await off.prepare()).code).toBe(1);
});

test("a PDF goes where the user said", async () => {
  const pdf = { ...CHOICE, printer: null, pages: null };
  const { log, print } = setUp({ choice: pdf, path: "/home/ada/a.pdf" });
  expect(await print("%PDF-1")).toBe(0);
  expect(log[0]).toEqual(["save", "/home/ada/a.pdf", "%PDF-1"]);
});

test("what cannot be printed is told to the user", async () => {
  const { asked, log, print } = setUp({ choice: CHOICE, path: null });
  const warn = console.warn;
  console.warn = () => {};
  try {
    expect(await print("%!PS-Adobe")).toBe(2);
  } finally {
    console.warn = warn;
  }
  expect(asked).toEqual([]);
  expect(log).toEqual([
    [
      "failed",
      "Document from Editor",
      "The program gave no PDF, the only kind that can be printed here.",
    ],
  ]);
});

test("a file that came after the question is not replaced", async () => {
  const pdf = { ...CHOICE, printer: null, pages: null };
  const { log, there, prepare, print } = setUp({ choice: pdf, path: "/home/ada/a.pdf" });
  const { results } = await prepare();
  there.add("/home/ada/a.pdf");
  expect(await print("%PDF-1", results["token"])).toBe(2);
  expect(log).toEqual([
    [
      "failed",
      "Document from Editor",
      "Another file is at /home/ada/a.pdf by now. Print it again to choose.",
    ],
  ]);
  // One that was there then was asked about.
  const again = await prepare();
  expect(await print("%PDF-2", again.results["token"])).toBe(0);
});

test("a document the user agreed to is printed though its program is gone", async () => {
  let answer = (_said: PrintAnswer) => {};
  const said = new Promise<PrintAnswer>((resolve) => {
    answer = resolve;
  });
  const { asked, log, print, close } = setUp(null, () => said);
  const over = print("%PDF-1");
  for (let tries = 0; tries < 2000 && !asked.length; tries++) await Bun.sleep(5);
  answer({ choice: CHOICE, path: null });
  await close();
  await over;
  for (let tries = 0; tries < 2000 && !log.length; tries++) await Bun.sleep(5);
  expect(log).toHaveLength(1);
});

test("only some dialogs are open at once", async () => {
  const answers: ((answer: null) => void)[] = [];
  const { asked, log, print } = setUp(null, () => new Promise((resolve) => answers.push(resolve)));
  const many = Array.from({ length: 10 }, (_, i) =>
    // The portal gives each request a path of its own.
    print("%PDF-1", undefined, undefined, `/r/many/${String(i)}`),
  );
  for (let tries = 0; tries < 2000 && log.length < 2; tries++) await Bun.sleep(5);
  for (let tries = 0; tries < 2000 && answers.length < 8; tries++) await Bun.sleep(5);
  expect([asked.length, log.length]).toEqual([8, 2]);
  for (const answer of answers) answer(null);
  const codes = await Promise.all(many);
  expect([1, 2].map((code) => codes.filter((each) => each === code).length)).toEqual([8, 2]);
  await Bun.sleep(20);
  const next = print("%PDF-1");
  for (let tries = 0; tries < 2000 && answers.length < 9; tries++) await Bun.sleep(5);
  expect(answers).toHaveLength(9);
  answers.at(-1)?.(null);
  await next;
});

const isOpen = (file: number) => {
  try {
    fstatSync(file);
    return true;
  } catch {
    return false;
  }
};

test("a document is read up to a size, only from a file, and is closed after what reads it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "print-"));
  const path = join(folder, "a");
  writeFileSync(path, `%PDF-${"x".repeat(3_000_000)}`);
  const document = givenDocument(openSync(path, "r"));
  await document.start();
  expect((await document.read()).length).toBe(3_000_005);
  document.close();
  expect(givenDocument(openSync(path, "r"), 2_000_000).start()).rejects.toThrow("too large");
  expect(givenDocument(openSync("/dev/null", "r")).start()).rejects.toThrow("no file");
  // Taken back while it is read.
  const file = openSync(path, "r");
  const taken = givenDocument(file);
  const reading = taken.read().then(
    () => "read",
    () => (isOpen(file) ? "stopped, and open still" : "closed too early"),
  );
  const state = { isOver: false };
  taken.close(() => {
    state.isOver = true;
  });
  expect(isOpen(file)).toBeTrue();
  expect(await reading).toBe("stopped, and open still");
  for (let tries = 0; tries < 2000 && !state.isOver; tries++) await Bun.sleep(5);
  expect(isOpen(file)).toBeFalse();
  rmSync(folder, { recursive: true });
});

test("a paper is known by its short name, too", () => {
  expect(paperOf("na_letter")).toBe("na_letter_8.5x11in");
  expect(paperOf("iso_b5_176x250mm")).toBe("iso_b5_176x250mm");
  expect(paperOf("custom")).toBeUndefined();
  expect(paperOf("")).toBeUndefined();
});
