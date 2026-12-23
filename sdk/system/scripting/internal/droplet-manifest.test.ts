import { afterEach, describe, expect, test } from "bun:test";
import { dropletFiles, type DropletFile } from "./droplet-files.ts";
import {
  dropletStem,
  dropletIdForStem,
  isDropletId,
  isDropletEntry,
  dropletIdForEntry,
  detectHandlers,
  dropletProblem,
  dropletKind,
  dropletRegistration,
  findMadeApp,
  madeAppIcon,
  madeAppNameProblem,
  madeAppRecord,
  madeAppRegistryFields,
  MADE_APP_ICON,
  isRegistrableDroplet,
} from "./droplet-manifest.ts";
import { CREDITS } from "../../apps/credits.ts";

describe("dropletStem", () => {
  test("strips .wren", () => {
    expect(dropletStem("AutoOrganize.wren")).toBe("AutoOrganize");
    expect(dropletStem("auto.WREN")).toBe("auto");
  });
  test("strips .wrench", () => {
    expect(dropletStem("Stopwatch.wrench")).toBe("Stopwatch");
    expect(dropletStem("Address Book.WRENCH")).toBe("Address Book");
  });
  test("passes through non-wren names", () => {
    expect(dropletStem("Readme.txt")).toBe("Readme.txt");
    expect(dropletStem("")).toBe("");
  });
});

describe("droplet ids", () => {
  test("round-trip", () => {
    const id = dropletIdForStem("AutoOrganize");
    expect(id).toBe("droplet:AutoOrganize");
    expect(isDropletId(id)).toBe(true);
    expect(isDropletId("scribe")).toBe(false);
    expect(isDropletId(null)).toBe(false);
  });
});

// Routing goes by what the droplet runner registered, never by the record's own
// word (sdk/wren/droplets.test.ts holds the runner's side).
const FOLDER = "/Home/Library/scripts/Droplets";
function registerFile(id: string, inode: string, over: Partial<DropletFile> = {}) {
  dropletFiles.set(id, { inode, hidden: false, folder: FOLDER, saved: true, ...over });
}
afterEach(() => {
  dropletFiles.clear();
});

describe("isDropletEntry / dropletIdForEntry", () => {
  test("entry with droplet appId", () => {
    const entry = { type: "app", appId: "droplet:Auto", path: "/somewhere/Auto.app" };
    expect(isDropletEntry(entry)).toBe(false);
    registerFile("droplet:Auto", "i1");
    expect(isDropletEntry(entry)).toBe(true);
    expect(dropletIdForEntry(entry)).toBe("droplet:Auto");
  });
  test("wren record stamped by Save as Droplet", () => {
    registerFile("droplet:Auto", "i1");
    const entry = { id: "i1", type: "wren", creator: "droplet:Auto", path: `${FOLDER}/Auto.wren` };
    expect(isDropletEntry(entry)).toBe(true);
    expect(dropletIdForEntry(entry)).toBe("droplet:Auto");
  });
  test("the stamp travels with a copy and marks nothing", () => {
    registerFile("droplet:Auto", "i1");
    const entry = { type: "wren", creator: "droplet:Auto" };
    expect(isDropletEntry({ ...entry, id: "i2", path: "/Home/Auto.wren" })).toBe(false);
    expect(isDropletEntry({ ...entry, path: "/Backup/Auto.wren" })).toBe(false);
    expect(isDropletEntry({ ...entry, id: "netfs:a", path: "/Neighbors/a/Auto.wren" })).toBe(false);
  });
  test("plain scribe-owned wren file is not a droplet route", () => {
    registerFile("droplet:Auto", "i1", { saved: false });
    const entry = { id: "i1", type: "wren", creator: "scribe", path: `${FOLDER}/Auto.wren` };
    expect(isDropletEntry(entry)).toBe(false);
    expect(dropletIdForEntry(entry)).toBe(null);
  });
  test("a script run from where it is, is none", () => {
    registerFile("droplet:Auto", "i1", { hidden: true, saved: false });
    expect(isDropletEntry({ id: "i1", type: "wren", path: "/Home/Auto.wren" })).toBe(false);
  });
  test("non-app entries", () => {
    expect(isDropletEntry(null)).toBe(false);
    expect(isDropletEntry({ type: "app", appId: "mail" })).toBe(false);
  });
});

describe("detectHandlers", () => {
  test("finds statics inside class Main", () => {
    const src = [
      "class Main is Droplet {",
      "  static onRun() {",
      '    System.print("hi")',
      "  }",
      "  static onOpen(path) {",
      "    Files.read(path)",
      "  }",
      "}",
    ].join("\n");
    expect(detectHandlers(src)).toEqual({
      onRun: true,
      onOpen: true,
      onIdle: false,
      onQuit: false,
    });
  });
  test("onIdle and onQuit", () => {
    const src = "class Main is Droplet {\n  static onIdle() {}\n  static onQuit() {}\n}";
    expect(detectHandlers(src)).toEqual({
      onRun: false,
      onOpen: false,
      onIdle: true,
      onQuit: true,
    });
  });
  test("no Main class → all false even when method names appear", () => {
    const src = "class Helper {\n  static onRun() {}\n}";
    expect(detectHandlers(src).onRun).toBe(false);
  });
  test("plain script → all false", () => {
    expect(detectHandlers('System.print("hi")')).toEqual({
      onRun: false,
      onOpen: false,
      onIdle: false,
      onQuit: false,
    });
  });
  test("an annotated onOpen counts", () => {
    const src = "class Main is Droplet {\n  static onOpen(path as FilePath) {}\n}";
    expect(detectHandlers(src).onOpen).toBe(true);
    const two = "class Main is Droplet {\n  static onOpen(a as String, b) {}\n}";
    expect(detectHandlers(two).onOpen).toBe(false);
  });
  test("onOpen requires an argument", () => {
    const src = "class Main is Droplet {\n  static onOpen() {}\n}";
    expect(detectHandlers(src).onOpen).toBe(false);
  });
});

describe("dropletProblem", () => {
  test("a Main that is a Droplet runs, and so does a script with no Main", () => {
    expect(dropletProblem("class Main is Droplet {\n  static onRun() {}\n}")).toBeNull();
    expect(dropletProblem('System.print("hi")')).toBeNull();
    expect(dropletProblem("class Helper {}\nHelper.new()")).toBeNull();
  });
  test("any other Main is refused with its line, fixed", () => {
    expect(dropletProblem('import "x" for Y\n\nclass Main {\n  static onRun() {}\n}')).toBe(
      "Main is not a Droplet, so the droplet did not run. Change line 3 to:\n  class Main is Droplet {\nDroplet declares onRun, onOpen, onIdle and onQuit; no import is needed.",
    );
    expect(dropletProblem("class Main is Base {\n}")).toContain("  class Main is Droplet {\n");
    expect(dropletProblem("  class Main{")).toContain(
      "Change line 1 to:\n  class Main is Droplet{",
    );
  });
});

describe("dropletKind", () => {
  test("by type or extension", () => {
    expect(dropletKind({ type: "wren", name: "x" })).toBe("wren");
    expect(dropletKind({ name: "x.wren" })).toBe("wren");
    expect(dropletKind({ type: "wrench", name: "x" })).toBe("wrench");
    expect(dropletKind({ name: "Clock.wrench" })).toBe("wrench");
    expect(dropletKind({ type: "note", name: "Readme" })).toBe(null);
    expect(dropletKind(null)).toBe(null);
  });
});

describe("made apps route like droplets", () => {
  test("a wrench record stamped by Make App routes to its droplet id", () => {
    registerFile("droplet:Stopwatch", "i1");
    const entry = {
      id: "i1",
      type: "wrench",
      creator: "droplet:Stopwatch",
      path: "/Home/Library/scripts/Droplets/Stopwatch.wrench",
    };
    expect(isDropletEntry(entry)).toBe(true);
    expect(dropletIdForEntry(entry)).toBe("droplet:Stopwatch");
  });
  test("a project owned by Wrench stays a document", () => {
    const entry = { type: "wrench", creator: "wrench", path: "/Home/Documents/Clock.wrench" };
    expect(isDropletEntry(entry)).toBe(false);
  });
});

describe("isRegistrableDroplet", () => {
  test("every Wren script; a Wrench project only once Make App stamped it", () => {
    expect(isRegistrableDroplet({ type: "wren", name: "A.wren", creator: "scribe" })).toBe(true);
    expect(isRegistrableDroplet({ type: "wrench", name: "B.wrench", creator: "droplet:B" })).toBe(
      true,
    );
    expect(isRegistrableDroplet({ type: "wrench", name: "C.wrench", creator: "wrench" })).toBe(
      false,
    );
    expect(isRegistrableDroplet({ type: "note", name: "Readme" })).toBe(false);
  });
});

describe("dropletRegistration", () => {
  test("a Wren script is listed under Start ▸ Droplets with the script icon", () => {
    expect(dropletRegistration({ type: "wren", name: "Auto.wren" }, false)).toEqual({
      kind: "wren",
      label: "Auto",
      category: "droplet",
      icon: "px-script",
      fileIcon: "px-script",
      description: "Wren droplet (Auto.wren)",
    });
  });
  test("a made app is a Start-menu app wearing its own icon", () => {
    const row = dropletRegistration(
      { type: "wrench", name: "Clock.wrench", icon: "px-clock" },
      false,
    );
    expect(row).toMatchObject({
      kind: "wrench",
      label: "Clock",
      category: "app",
      icon: "px-clock",
    });
  });
  test("made without the Start menu it stays in Droplets; unmarked it wears Wrench's icon", () => {
    const row = dropletRegistration(
      { type: "wrench", name: "Clock.wrench", startMenu: false },
      false,
    );
    expect(row).toMatchObject({ category: "droplet", icon: MADE_APP_ICON });
  });
  test("a made wallpaper or screensaver is that kind, listed where its kind is", () => {
    for (const kind of ["wallpaper", "saver"] as const) {
      const row = dropletRegistration(
        { type: "wrench", name: "Bouncer.wrench", app: { kind } },
        false,
      );
      expect(row).toMatchObject({ appKind: kind, category: kind });
    }
    // Anything else, or an ad-hoc run, is an app in windows.
    expect(
      dropletRegistration({ type: "wrench", name: "B.wrench", app: { kind: "x" } }, false),
    ).toMatchObject({ appKind: "app", category: "app" });
    expect(
      dropletRegistration({ type: "wrench", name: "B.wrench", app: { kind: "game" } }, true),
    ).toMatchObject({ appKind: "app", category: "shell" });
    expect(
      dropletRegistration({ type: "wrench", name: "B.wrench", app: { kind: "game" } }, false),
    ).toMatchObject({ appKind: "app", category: "app" });
  });
  test("an ad-hoc run is hidden either way", () => {
    expect(dropletRegistration({ type: "wrench", name: "C.wrench" }, true).category).toBe("shell");
    expect(dropletRegistration({ type: "wren", name: "C.wren" }, true).category).toBe("shell");
  });
});

describe("Make App records", () => {
  test("the icon class", () => {
    expect(madeAppIcon("clock")).toBe("px-clock");
    expect(madeAppIcon("")).toBe(MADE_APP_ICON);
  });
  test("names", () => {
    expect(madeAppNameProblem("Stopwatch", ["Calculator"])).toBe(null);
    expect(madeAppNameProblem("  ", [])).toBe("Give the app a name.");
    expect(madeAppNameProblem("a/b", [])).toMatch(/cannot contain/);
    expect(madeAppNameProblem("a:b", [])).toMatch(/cannot contain/);
    expect(madeAppNameProblem(".hidden", [])).toMatch(/dot/);
    expect(madeAppNameProblem("calculator", ["Calculator"])).toMatch(/already an app called/);
  });
  test("re-making finds the file made from the same project", () => {
    const files = [
      { type: "wren", madeFrom: "p1" },
      { type: "wrench", madeFrom: "p2", name: "B.wrench" },
      { type: "wrench", madeFrom: "p1", name: "A.wrench" },
    ];
    expect(findMadeApp(files, "p1")?.name).toBe("A.wrench");
    expect(findMadeApp(files, "p3")).toBe(null);
  });
  test("a made app opened on its own file is its own source", () => {
    const files = [{ id: "d1", type: "wrench", madeFrom: null, name: "Stopwatch.wrench" }];
    expect(findMadeApp(files, "d1")?.name).toBe("Stopwatch.wrench");
  });
  test("the record is stamped to its droplet id and carries what registration reads", () => {
    expect(
      madeAppRecord({ body: "{}", stem: "Clock", icon: "clock", startMenu: true, sourceId: "p1" }),
    ).toEqual({
      type: "wrench",
      creator: "droplet:Clock",
      body: "{}",
      icon: { base: "px-clock" },
      startMenu: true,
      madeFrom: "p1",
      app: null,
      sourcePath: "",
      libraries: {},
    });
    // The libraries it imports ride along, with the file they resolve from.
    const LIB = "/Home/Lib/Contacts.wrench";
    expect(
      madeAppRecord({
        body: "{}",
        stem: "Book",
        icon: "",
        startMenu: false,
        sourceId: "p2",
        sourcePath: "/Home/Documents/Book.wrench",
        libraries: { [LIB]: "version: 8" },
      }),
    ).toMatchObject({
      sourcePath: "/Home/Documents/Book.wrench",
      libraries: { [LIB]: "version: 8" },
    });
  });

  test("a made app's declarations become its registry row's claims", () => {
    const app = {
      scheme: "notes",
      opens: ["note"],
      openExts: ["txt"],
      creates: [{ label: "Sticky Note", type: "note", defaultName: "Untitled note" }],
      packages: ["sample"],
    };
    const row = dropletRegistration({ name: "Notes.wrench", type: "wrench", app }, false);
    expect(row).toMatchObject({
      scheme: "notes",
      opens: ["note"],
      openExts: ["txt"],
      packages: ["sample"],
      creates: [
        {
          label: "Sticky Note",
          type: "note",
          defaultName: "Untitled note",
          // A file it makes opens with it.
          defaultRecord: { type: "note", creator: "droplet:Notes" },
        },
      ],
    });
    // An ad-hoc run claims nothing; a malformed stamp claims what it can.
    expect(
      dropletRegistration({ name: "Notes.wrench", type: "wrench", app }, true),
    ).not.toHaveProperty("opens");
    const loose = madeAppRegistryFields({ opens: ["note", 3], creates: [{ label: 1 }] }, "d:x");
    expect(loose).toEqual({ opens: ["note"] });
  });

  test("a made app's file actions become the registry's, icons as px- classes", () => {
    const fields = madeAppRegistryFields(
      {
        fileActions: [
          {
            id: "subscribe",
            label: "Subscribe",
            icon: "calendar-2",
            match: { ext: "ics", under: "/Neighbors" },
          },
          // No matcher: it would be offered on every file.
          { id: "all", label: "Everything", match: {} },
        ],
      },
      "calendar",
    );
    expect(fields).toEqual({
      fileActions: [
        {
          id: "subscribe",
          label: "Subscribe",
          icon: "px-calendar-2",
          match: [{ ext: "ics", under: "/Neighbors" }],
        },
      ],
    });
  });

  test("Open With extensions become secondaryOpens, credits the registry's", () => {
    const own = { name: "tinylib", license: "MIT", licenseText: "Do as you like." };
    expect(
      madeAppRegistryFields(
        {
          openExts: ["zip"],
          openWithExts: ["iso", "img"],
          credits: ["libarchive", own, "no-such-library", { name: "unlicensed" }],
        },
        "unpacker",
      ),
    ).toEqual({
      openExts: ["zip"],
      secondaryOpens: [{ type: "file", ext: ["iso", "img"] }],
      credits: [CREDITS.libarchive, own],
    });
  });

  test("a made app's verbs and events become dictionary declarations", () => {
    const row = madeAppRegistryFields(
      {
        verbs: [
          {
            name: "newNote",
            description: "Makes one.",
            args: [
              { name: "text", type: "string" },
              { name: "due", type: "string", optional: true },
            ],
            returns: "string",
          },
        ],
        events: [{ name: "saved", payload: [{ name: "path", type: "string" }] }],
      },
      "droplet:Memo Pad",
    );
    expect(row.verbs).toEqual({
      newNote: {
        description: "Makes one.",
        args: { text: "string", due: { type: "string", optional: true } },
        raises: false,
        returns: "string",
      },
    });
    expect(row.events).toEqual({
      saved: { description: "", payload: { path: "string" }, topic: "memopad.saved" },
    });
  });
});
