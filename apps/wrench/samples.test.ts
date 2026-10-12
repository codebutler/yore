// Every sample under samples/ is a committed project AND an acceptance
// fixture: it must parse, its generated prelude and form text must compile on
// the real Wren VM, and its handlers must do what the sample promises. The
// host here is an in-memory stand-in for runtime.ts's bridge (same prelude,
// same coercion), so what is asserted is the Wren the user would run.

import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { RichTextEditor } from "../../sdk/gui/content.ts";
import { menuRows, sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { readFileSync, readdirSync } from "node:fs";
import { Color } from "../../sdk/std/color.ts";
import {
  documentProject,
  parseProject,
  projectResource,
  serializeProject,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import {
  startTestRun,
  type TestRun,
  type TestRunOptions,
} from "../../sdk/wren/runtime/test-run.ts";
import { type FormDoc } from "../../sdk/wren/runtime/form-model.ts";
import { formArg, storeHistorySource } from "../../sdk/wren/runtime/prelude.ts";
import { createTestMailbox } from "../../sdk/wren/runtime/test-mail.ts";
import { createTestChatHub } from "../../sdk/wren/runtime/test-chat.ts";
import { createTestSessionHub } from "../../sdk/wren/runtime/test-session.ts";
import { createTestShelf } from "../../sdk/wren/runtime/test-shelf.ts";
import { createTestSharing } from "../../sdk/wren/runtime/test-sharing.ts";
import { createTestRoomHub } from "../../sdk/wren/runtime/test-rooms.ts";
import { tick } from "../../sdk/wren/test-vm.ts";
import { APPS, bindAppRuntime, type AppManifest } from "../../sdk/system/apps.ts";
import { createAppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { manifest as wrenchManifest } from "./manifest.ts";

import { Button, Checkbox, Input, Text, type WidgetNode } from "../../sdk/gui/toolkit.ts";

const DIR = new URL("./samples/", import.meta.url);

// Signature tells Wrench what to do (`import "apps" for Wrench`): the
// program's "apps" module is made from the roster, which boot fills.
const releaseApps = !APPS.wrench
  ? bindAppRuntime(
      createAppRuntime({
        catalog: { wrench: wrenchManifest as AppManifest },
        events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
        scheduling: {
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          scheduleFrame: () => () => {},
        },
        windows: { showHideMilliseconds: 0, close: async () => true },
        createFactoryContext: () => {
          throw new Error("The samples test does not launch apps");
        },
        loadDevelopmentHost: async () => {
          throw new Error("No development host");
        },
      }),
    )
  : null;
afterAll(() => releaseApps?.());

function loadProject(file: string): ProjectDoc {
  return parseProject(
    readFileSync(
      new URL(
        file,
        file == "star-rating.wrench"
          ? new URL("../../test-fixtures/wrench/", import.meta.url)
          : DIR,
      ),
      "utf8",
    ),
  );
}

/** A one-form sample's form. */
function load(file: string): FormDoc {
  return loadProject(file).forms[0]!.doc;
}

/** Boot a sample the way runtime.ts does, over an in-memory host. */
function run(doc: FormDoc | ProjectDoc, opts: TestRunOptions = {}) {
  const project: ProjectDoc =
    "forms" in doc ? doc : { ...parseProject(""), forms: [{ id: "f_1", doc }] };
  return startTestRun(project, {
    libraries: new Map([
      [CONTACTS_LIBRARY, readFileSync(new URL("contacts-library.wrench", DIR), "utf8")],
      [REVIEW_CONTROLS, readFileSync(new URL("review-controls.wrench", DIR), "utf8")],
    ]),
    ...opts,
  });
}

// Where Address Book imports the Contacts library from (sample-catalog.ts
// installs it there when Address Book is opened).
const CONTACTS_LIBRARY = "/Home/Library/Wrench/Libraries/Contacts.wrench";

// Where Dinner Review imports the Review Controls pack from (opening it
// installs the pack there, in the Controls folder).
const REVIEW_CONTROLS = "/Home/Library/Wrench/Controls/Review Controls.wrench";
const CARD_TABLE_LIBRARY = "/Home/Library/Wrench/Libraries/Card Table.wrench";

/** What a sample needs to run: Address Book, its library; Dinner Review, its
 *  pack. */
function sampleOptions(file: string): TestRunOptions {
  if (file === "solitaire.wrench" || file === "hearts.wrench")
    return {
      libraries: new Map([
        [CARD_TABLE_LIBRARY, readFileSync(new URL("card-table-library.wrench", DIR), "utf8")],
      ]),
    };
  if (file === "dinner-review.wrench")
    return {
      file: "/Home/Documents/Dinner Review.wrench",
      libraries: new Map([
        [REVIEW_CONTROLS, readFileSync(new URL("review-controls.wrench", DIR), "utf8")],
      ]),
    };
  if (file !== "address-book.wrench") return {};
  return {
    file: "/Home/Documents/Address Book.wrench",
    libraries: new Map([
      [CONTACTS_LIBRARY, readFileSync(new URL("contacts-library.wrench", DIR), "utf8")],
    ]),
  };
}

test("every sample parses, and its prelude and code compile", async () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".wrench"));
  expect(files.sort()).toEqual([
    "20q.wrench",
    "address-book.wrench",
    "analog-clock.wrench",
    "arkanoid.wrench",
    "asteroids.wrench",
    "beat-box.wrench",
    "bill-splitter.wrench",
    "bouncing-shapes.wrench",
    "card-table-library.wrench",
    "chat-room.wrench",
    "chomp.wrench",
    "contacts-library.wrench",
    "countdown.wrench",
    "desk-setup.wrench",
    "dinner-review.wrench",
    "drag-and-drop.wrench",
    "flashcards.wrench",
    "front-porch.wrench",
    "glyph-finder.wrench",
    "hashtag-wall.wrench",
    "hearts.wrench",
    "hello-terminal.wrench",
    "hello.wrench",
    "invaders.wrench",
    "ledger.wrench",
    "life.wrench",
    "mines.wrench",
    "minesweeper.wrench",
    "note-to-self.wrench",
    "notes.wrench",
    "oscilloscope.wrench",
    "pinball.wrench",
    "reaction-test.wrench",
    "reversi.wrench",
    "review-controls.wrench",
    "serpent.wrench",
    "shelf.wrench",
    "signature.wrench",
    "sketchbook.wrench",
    "solitaire.wrench",
    "stopwatch.wrench",
    "tasks-code.wrench",
    "tasks-form.wrench",
    "teapot.wrench",
    "telnet.wrench",
    "tetris.wrench",
    "tic-tac-toe.wrench",
    "walls.wrench",
    "warp.wrench",
  ]);
  // The gallery lists exactly the committed samples.
  const { SAMPLES } = await import("./sample-catalog.ts");
  expect(SAMPLES.map((s) => s.file).sort()).toEqual(files.sort());
  for (const file of files) {
    const sample = await run(loadProject(file), sampleOptions(file));
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  }
}, 30_000);

test("every sample is in canonical form: parse → write gives the same bytes", () => {
  // Samples hold only non-default values, in the writer's key order, so a
  // save in Wrench leaves an untouched sample byte-identical.
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".wrench"))) {
    const text = readFileSync(
      new URL(
        file,
        file == "star-rating.wrench"
          ? new URL("../../test-fixtures/wrench/", import.meta.url)
          : DIR,
      ),
      "utf8",
    );
    expect([file, serializeProject(parseProject(text))]).toEqual([file, text]);
  }
});

test("every sample carries its own name, so it never opens as its draft's", async () => {
  // A sample opens as a new draft; with no project name the Project tree and
  // Program.title fall back to the draft's file name ("Draft").
  const { SAMPLES } = await import("./sample-catalog.ts");
  const unnamed = SAMPLES.filter((s) => !loadProject(s.file).project.name).map((s) => s.file);
  expect(unnamed).toEqual([]);
});

test("every example exposes its launch mode in Run Targets", async () => {
  const { SAMPLES } = await import("./sample-catalog.ts");
  for (const sample of SAMPLES) {
    const project = loadProject(sample.file);
    expect(project.project.app.entries.length).toBeGreaterThan(0);
    for (const target of project.project.app.entries) {
      expect(
        target.startup === "Main.run()" || project.forms.some((form) => form.id === target.startup),
      ).toBe(true);
    }
  }
});

test("converted games start in their window target by default", () => {
  for (const [file, targetId] of [
    ["arkanoid.wrench", "arkanoid-app"],
    ["asteroids.wrench", "asteroids-app"],
    ["chomp.wrench", "chomp-app"],
    ["invaders.wrench", "invaders-app"],
    ["mines.wrench", "mines-app"],
    ["pinball.wrench", "pinball"],
    ["reversi.wrench", "reversi"],
    ["walls.wrench", "walls-app"],
  ]) {
    const project = loadProject(file);
    expect(project.project.defaultTarget).toBe(targetId);
    expect(project.project.app.kind).toBe("app");
    expect(project.project.startup).toBe(
      project.project.app.entries.find((entry) => entry.id === targetId)?.startup,
    );
  }
});

describe("Hello", () => {
  test("Label + TextBox + Button; a click greets in the label and a Dialog.alert", async () => {
    const doc = load("hello.wrench");
    expect(doc.controls.map((c) => c.type)).toEqual(["Text", "Input", "Button"]);
    // The greeting's Format is Markdown: its designed text shows formatted.
    expect(doc.controls[0]!.props.format).toBe("markdown");
    const sample = await run(doc);
    expect(sample.get("greeting", "text")).toBe("What's your **name**?");
    sample.type("nameText", "value", "Ada");
    await sample.fire("helloButton", "Click");
    expect(sample.get("greeting", "text")).toBe("Hello, Ada!");
    expect(sample.messages).toEqual(["Hello, Ada!"]);
    sample.vm.dispose();
  });
});

describe("Bill Splitter", () => {
  test("people, items, tax and tip; totals add up; save, new, open, copy", async () => {
    const files = new Map<string, string>();
    const PATH = "/Home/Documents/Dinner.json";
    const sample = await run(loadProject("bill-splitter.wrench"), {
      files,
      answers: [PATH, "New Bill", PATH],
    });
    const totals = () => String(sample.get("totals", "options")).split("\n");
    const cents = (row: string) => Math.round(Number(row.replace(/^.*\$/, "")) * 100);
    const grand = () => cents(String(sample.get("summary", "text")));
    // The example dinner: three people, three items, 8.875% tax, 18% tip.
    expect(totals()).toEqual(["Ada: $30.45", "Grace: $30.45", "Linus: $24.74"]);
    expect(sample.get("summary", "text")).toBe(
      "Items $67.50  ·  Tax $5.99  ·  Tip $12.15  ·  Total $85.64",
    );
    expect(totals().reduce((a, r) => a + cents(r), 0)).toBe(grand());

    // Enter in the name box adds a person, and preventDefault keeps the
    // Enter out of the text (the held key's serial is reported).
    sample.type("personName", "value", "Katherine");
    await sample.fire("personName", "KeyDown", { key: "Enter", serial: 41 });
    expect(sample.prevented).toEqual([41]);
    expect(totals()).toHaveLength(4);
    expect(sample.get("personName", "value")).toBe("");

    // A shared cake, then a fixed split that doesn't add up is refused.
    sample.type("itemName", "value", "Cake");
    sample.type("itemAmount", "value", "12");
    await sample.fire("addItemButton", "Click");
    expect(String(sample.get("itemList", "options")).split("\n").at(-1)).toBe(
      "Cake — $12.00 — everyone",
    );
    sample.type("itemName", "value", "Cab");
    sample.type("itemAmount", "value", "20");
    sample.type("splitMode", "selectedIndex", 3);
    await sample.fire("splitMode", "Change");
    expect(sample.get("splitParts", "enabled")).toBe(true);
    sample.type("splitParts", "value", "5, 5, 5, 4");
    await sample.fire("addItemButton", "Click");
    expect(sample.get("status", "text")).toBe(
      "Fixed amounts for Cab add up to $19.00, not $20.00.",
    );
    sample.type("splitParts", "value", "5, 5, 5, 5");
    await sample.fire("addItemButton", "Click");
    expect(sample.get("status", "text")).toBe("");

    // 20% after tax: one shared handler hears the radio and the check box.
    sample.type("tip18", "checked", false);
    sample.type("tip20", "checked", true);
    await sample.fire("tip20", "Click");
    sample.type("tipAfterTax", "checked", true);
    await sample.fire("tipAfterTax", "Click");
    expect(String(sample.get("summary", "text"))).toContain("Items $99.50");
    // 20% of 99.50 + 8.83 tax = 21.666 → $21.67.
    expect(String(sample.get("summary", "text"))).toContain("Tip $21.67");
    expect(totals().reduce((a, r) => a + cents(r), 0)).toBe(grand());

    // Copy, save, start over, open it again.
    await sample.fire("copyButton", "Click");
    expect(sample.clipboard.text.split("\n").at(-1)).toBe(
      `Total ${String(sample.get("summary", "text")).replace(/^.*Total /, "")}`,
    );
    const before = totals();
    await sample.fire("saveButton", "Click");
    expect(JSON.parse(files.get(PATH)!).people).toEqual(["Ada", "Grace", "Linus", "Katherine"]);
    await sample.fire("newButton", "Click");
    expect(sample.get("totals", "options")).toBe("");
    expect(sample.get("status", "text")).toBe("Add the people who are paying.");
    await sample.fire("openButton", "Click");
    expect(totals()).toEqual(before);
    expect(sample.get("tip20", "checked")).toBe(true);
    expect(sample.get("tipAfterTax", "checked")).toBe(true);
    expect(sample.get("status", "text")).toBe(`Opened ${PATH}.`);
    expect(sample.messages).toContain(
      "Start a new bill? This one is not kept unless you saved it.",
    );
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Beat Box", () => {
  test("pads made with Button.new(); Play schedules Audio.tone on the audio clock", async () => {
    const sample = await run(loadProject("beat-box.wrench"));
    expect(sample.get("status", "text")).toBe("110 BPM");
    // Four rows of eight pads, made at run time, plus the row labels.
    expect(sample.controls("BeatBox").length).toBe(5 + 4 * 8 + 4);
    await sample.fire("playButton", "Click");
    expect(sample.get("playButton", "text")).toBe("&Stop");
    const [clock] = sample.timers().filter((t) => t.ms === 25);
    expect(clock).toBeTruthy();
    // Half a second of ticks: 110 BPM eighths are 30/110 s apart.
    for (let i = 0; i < 20; i++) {
      sample.audio.now += 0.025;
      await sample.tick(clock!.id);
    }
    const at = sample.tones.map((t) => Number(t.at));
    expect(at.every((t) => t > 0)).toBe(true);
    // Step 0 plays a kick (the only sine) and a hat; step 1 a hat alone.
    const kicks = sample.tones.filter((t) => t.type === "sine");
    expect(kicks.length).toBeGreaterThan(0);
    expect(kicks[0]).toMatchObject({ freq: 140, endFreq: 45 });
    const hats = sample.tones.filter((t) => t.freq === 7000).map((t) => Number(t.at));
    expect(hats[1]! - hats[0]!).toBeCloseTo(30 / 110, 5);
    // Faster, then stop.
    await sample.fire("fasterButton", "Click");
    expect(sample.get("status", "text")).toBe("120 BPM");
    await sample.fire("playButton", "Click");
    expect(sample.get("playButton", "text")).toBe("&Play");
    expect(sample.timers().filter((t) => t.ms === 25)).toHaveLength(0);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Glyph Finder", () => {
  test("Http.fetch reads the catalogue as JSON; typing filters; a double-click copies", async () => {
    const catalogue = { pixelarticons: ["search.svg", "home.svg"], yore: ["search-web.svg"] };
    const web = new Map([["img/icons/manifest.json", JSON.stringify(catalogue)]]);
    const sample = await run(loadProject("glyph-finder.wrench"), { web });
    const shown = () => String(sample.get("results", "options")).split("\n").sort();
    expect(shown()).toEqual(["pixelarticons/home", "pixelarticons/search", "yore/search-web"]);
    expect(sample.get("status", "text")).toBe("3 glyphs");
    sample.type("query", "value", "search");
    await sample.fire("query", "Input");
    expect(shown()).toEqual(["pixelarticons/search", "yore/search-web"]);
    const first = String(sample.get("results", "options")).split("\n")[0]!;
    sample.type("results", "selectedIndex", 0);
    await sample.fire("results", "ItemDoubleClick");
    expect(sample.clipboard.text).toBe(first.slice(first.indexOf("/") + 1));
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("no catalogue: the status says why", async () => {
    const sample = await run(loadProject("glyph-finder.wrench"));
    expect(sample.get("status", "text")).toBe("No catalogue (HTTP 404).");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Hashtag Wall", () => {
  test("a post tagged #yore appears on the wall; untagged text gets the tag", async () => {
    const wall = await run(loadProject("hashtag-wall.wrench"));
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(wall.get("status", "text")).toBe("On the in-memory network.");
    wall.type("message", "value", "hello");
    await wall.fire("postButton", "Click");
    await settle();
    const lines = String(wall.get("wall", "options")).split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEndWith(": hello #yore");
    expect(wall.get("message", "value")).toBe("");
    expect(wall.vm.errors()).toEqual([]);
    wall.vm.dispose();
  });
});

describe("Note to Self", () => {
  test("a note sent to yourself arrives, and the inbox list follows", async () => {
    const mailbox = createTestMailbox({ pubkey: "ab".repeat(32), screenName: "Ada" });
    mailbox.receive({ fromName: "Yore", subject: "Welcome to Yore Mail" });
    const note = await run(loadProject("note-to-self.wrench"), { mailbox });
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(note.get("inbox", "options")).toBe("Yore: Welcome to Yore Mail");

    await note.fire("sendButton", "Click");
    await settle();
    expect(note.get("status", "text")).toBe("Give it a subject.");

    note.type("subject", "value", "Buy milk");
    note.type("body", "value", "and bread");
    await note.fire("sendButton", "Click");
    await settle();
    expect(note.get("status", "text")).toBe("Arrived: Buy milk");
    expect(String(note.get("inbox", "options")).split("\n")).toEqual([
      "Ada: Buy milk",
      "Yore: Welcome to Yore Mail",
    ]);
    expect(mailbox.folders.get("Inbox")![0]!.envelope.body).toBe("and bread");
    expect(note.get("subject", "value")).toBe("");
    // A test run's program has no file, so nothing it answered was saved.
    await note.fire("forgetButton", "Click");
    await settle();
    expect(note.get("status", "text")).toBe("Nothing saved (Once, or never asked).");
    expect(note.vm.errors()).toEqual([]);
    note.vm.dispose();
  });
});

describe("Front Porch", () => {
  test("renames the desktop, shares and unshares a folder, and follows the lines", async () => {
    const sharing = createTestSharing();
    const sample = await run(loadProject("front-porch.wrench"), { sharing });
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(sample.get("nameBox", "value")).toBe("Ada's Desk");
    expect(sample.get("sharingBox", "checked")).toBe(true);
    expect(sample.get("folderList", "options")).toBe("/Shared");
    expect(String(sample.get("netLabel", "text"))).toContain("Internet: off");

    sample.type("nameBox", "value", "  Porch  ");
    await sample.fire("renameButton", "Click");
    expect(sharing.name).toBe("Porch");
    expect(sample.get("status", "text")).toBe("Neighbors now see Porch.");

    sample.type("sharingBox", "checked", false);
    await sample.fire("sharingBox", "Click");
    await settle();
    expect(sample.get("sharingBox", "checked")).toBe(false);

    sample.type("folderList", "selectedIndex", 0);
    await sample.fire("removeButton", "Click");
    await settle();
    expect(sample.get("status", "text")).toBe("Stopped sharing /Shared.");
    expect(sample.get("folderList", "options")).toBe("(nothing shared)");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Shelf", () => {
  test("lists packages and synced folders; installs, removes, pauses and copies an invite", async () => {
    const shelf = createTestShelf();
    const sample = await run(loadProject("shelf.wrench"), { shelf });
    expect(sample.get("packageList", "options")).toBe("Omnia Reference — not installed");
    expect(sample.get("shareList", "options")).toBe("Recipes — /Home/Sync/Recipes");

    await sample.fire("installButton", "Click");
    expect(sample.get("status", "text")).toBe("Pick a package.");
    sample.type("packageList", "selectedIndex", 0);
    await sample.fire("installButton", "Click");
    expect(sample.get("status", "text")).toBe("Omnia Reference is installed.");
    expect(sample.get("packageList", "options")).toBe("Omnia Reference — installed");
    await sample.fire("removeButton", "Click");
    expect(shelf.packages[0]!.state).toBe("missing");

    sample.type("shareList", "selectedIndex", 0);
    await sample.fire("pauseButton", "Click");
    expect(shelf.shares[0]!.paused).toBe(true);
    expect(sample.get("shareList", "options")).toBe("Recipes (paused) — /Home/Sync/Recipes");
    await sample.fire("inviteButton", "Click");
    expect(sample.clipboard.text).toBe("sync:join?s=secret-share-1&k=me");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Desk Setup", () => {
  test("its controls read and change the desktop's own settings", async () => {
    // The settings live in localStorage, which a headless run has none of.
    const releaseStorage = bindTestStorage(new Map<string, string>());
    const appearance = await import("../../sdk/system/appearance.ts");
    const speech = await import("../../sdk/system/speech.ts");
    const screensaver = await import("../../sdk/system/screensaver.ts");
    appearance.setAccent("blue");
    appearance.setFxEnabled("wobbly", false);
    const sample = await run(loadProject("desk-setup.wrench"));
    expect(sample.get("accent", "selectedIndex")).toBe(0);
    expect(sample.get("wobbly", "checked")).toBe(false);

    const green = appearance.accentSwatches().findIndex((s) => s.id === "green");
    sample.type("accent", "selectedIndex", green);
    await sample.fire("accent", "Change");
    expect(appearance.accentId()).toBe("green");

    sample.type("wobbly", "checked", true);
    await sample.fire("wobbly", "Click");
    expect(appearance.fxEnabled("wobbly")).toBe(true);

    sample.type("saverWait", "selectedIndex", 3);
    await sample.fire("saverWait", "Change");
    expect(screensaver.getConfig().timeoutSec).toBe(null);

    sample.type("speakAlerts", "checked", true);
    await sample.fire("speakAlerts", "Click");
    expect(speech.alertPrefs().textOn).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
    appearance.setAccent("blue");
    releaseStorage();
  });
});

describe("Tic-Tac-Toe for Two", () => {
  test("a host and a guest share one board over a YoreLink session", async () => {
    const sessions = createTestSessionHub();
    const settle = async () => {
      for (let i = 0; i < 6; i++) await tick();
    };
    const ada = await run(loadProject("tic-tac-toe.wrench"), {
      sessions,
      screenName: "Ada",
    });
    expect(ada.get("status", "text")).toBe("X to play");
    await ada.fire("hostButton", "Click");
    await settle();
    const invite = String(ada.get("invite", "value"));
    expect(invite.startsWith("yorelink:join?")).toBe(true);
    expect(ada.get("status", "text")).toBe("Waiting for a second player");
    // Nobody to play with yet: the cell stays empty.
    await ada.fire("cell4", "Click");
    expect(ada.get("cell4", "text")).toBe("");

    const grace = await run(loadProject("tic-tac-toe.wrench"), {
      sessions,
      screenName: "Grace",
    });
    grace.type("invite", "value", invite);
    await grace.fire("joinButton", "Click");
    await settle();
    expect(grace.get("status", "text")).toBe("Their move");
    expect(ada.get("status", "text")).toBe("Your move (X)");
    expect(ada.get("people", "text")).toBe("Ada (host), Grace (peer)");

    await ada.fire("cell4", "Click");
    await settle();
    expect(grace.get("cell4", "text")).toBe("X");
    expect(grace.get("status", "text")).toBe("Your move (O)");
    // Not O's turn on Ada's side, and X cannot move twice.
    await ada.fire("cell0", "Click");
    await settle();
    expect(grace.get("cell0", "text")).toBe("");

    for (const [who, cell] of [
      [grace, "cell0"],
      [ada, "cell3"],
      [grace, "cell1"],
      [ada, "cell5"],
    ] as const) {
      await who.fire(cell, "Click");
      await settle();
    }
    expect(ada.get("status", "text")).toBe("You win!");
    expect(grace.get("status", "text")).toBe("X wins");

    await grace.fire("newButton", "Click");
    await settle();
    expect(ada.get("cell4", "text")).toBe("");
    expect(ada.get("status", "text")).toBe("Your move (X)");
    ada.vm.dispose();
    grace.vm.dispose();
  });
});

describe("Chat Room: Buzz", () => {
  test("two users in one Buzz room: lines, /me, members and history", async () => {
    const chat = createTestChatHub();
    const ada = await run(loadProject("chat-room.wrench"), { chat, screenName: "Ada" });
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(ada.get("status", "text")).toBe("Nobody else here yet.");
    ada.type("message", "value", "hello, lounge");
    await ada.fire("sendButton", "Click");
    await settle();
    expect(ada.get("log", "options")).toBe("Ada: hello, lounge");

    const grace = await run(loadProject("chat-room.wrench"), { chat, screenName: "Grace" });
    await settle();
    // Grace sees what was said before she came (the room's history).
    expect(grace.get("log", "options")).toBe("Ada: hello, lounge");
    expect(ada.get("status", "text")).toBe("1 other person here");
    grace.type("message", "value", "/me waves");
    await grace.fire("sendButton", "Click");
    await settle();
    expect(String(ada.get("log", "options")).split("\n")).toEqual([
      "Ada: hello, lounge",
      "— Grace came in",
      "* Grace waves",
    ]);
    expect(ada.vm.errors()).toEqual([]);
    expect(grace.vm.errors()).toEqual([]);
    ada.vm.dispose();
    grace.vm.dispose();
  });
});

describe("Chat Room", () => {
  test("two programs in one room: a line sent reaches both logs; peers come and go", async () => {
    const hub = createTestRoomHub();
    const ada = await run(loadProject("chat-room.wrench"), {
      network: { hub, peer: "peer-ada" },
      screenName: "Ada",
    });
    ada.type("transport", "selectedIndex", 1);
    await ada.fire("connectButton", "Click");
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(ada.get("status", "text")).toBe("Nobody else here yet.");
    const grace = await run(loadProject("chat-room.wrench"), {
      network: { hub, peer: "peer-grace" },
      screenName: "Grace",
    });
    grace.type("transport", "selectedIndex", 1);
    await grace.fire("connectButton", "Click");
    await settle();
    expect(ada.get("status", "text")).toBe("1 other person here");
    expect(grace.get("status", "text")).toBe("1 other person here");

    ada.type("message", "value", "hello, room");
    await ada.fire("sendButton", "Click");
    await settle();
    expect(ada.get("log", "options")).toBe("Ada: hello, room");
    expect(grace.get("log", "options")).toBe("Ada: hello, room");
    expect(ada.get("message", "value")).toBe("");
    // One send to the room, one back to itself.
    expect(hub.sent.map(([, channel, from, to]) => [channel, from, to])).toEqual([
      ["chat", "peer-ada", null],
      ["chat", "peer-ada", "peer-ada"],
    ]);

    grace.type("message", "value", "hi Ada");
    await grace.fire("sendButton", "Click");
    await settle();
    expect(String(ada.get("log", "options")).split("\n")).toEqual([
      "Ada: hello, room",
      "Grace: hi Ada",
    ]);

    // An empty line sends nothing; ending a run leaves the room.
    ada.type("message", "value", "   ");
    await ada.fire("sendButton", "Click");
    expect(hub.sent).toHaveLength(4);
    grace.vm.dispose();
    await settle();
    expect(ada.vm.errors()).toEqual([]);
    ada.vm.dispose();
  });
});

describe("Stopwatch", () => {
  test("Start enables the tray Timer, each Tick counts a tenth into a tray Signal the bound readout shows, Reset zeroes", async () => {
    const sample = await run(load("stopwatch.wrench"));
    expect(sample.get("startButton", "default")).toBe(true);
    expect(sample.get("resetButton", "cancel")).toBe(true);
    // The Timer and the count are components in the form's tray (F16 § 4);
    // the readout's Text is a formula over the count (§ 5): no code sets it.
    expect(sample.get("readout", "text")).toBe("0.0");
    const [tick] = sample.timers();
    expect(tick).toMatchObject({ kind: "timer", ms: 100, enabled: false, formId: "f_1" });
    await sample.fire("startButton", "Click");
    expect(tick!.enabled).toBe(true);
    expect(sample.get("startButton", "text")).toBe("&Stop");
    for (let i = 0; i < 12; i++) await sample.tick(tick!.id);
    expect(sample.get("readout", "text")).toBe("1.2");
    await sample.fire("startButton", "Click");
    expect(tick!.enabled).toBe(false);
    await sample.fire("resetButton", "Click");
    expect(sample.get("readout", "text")).toBe("0.0");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

async function addressBookLabels(sample: TestRun): Promise<string[]> {
  const before = sample.vm.output().length;
  await sample.vm.interpret(
    'System.print(Contacts.matching(Forms.Book.rolodex, Forms.Book.search.value).map {|c| c.name.value }.join("\\n"))',
    { library: true },
  );
  expect(sample.vm.errors()).toEqual([]);
  const labels = sample.vm.output().slice(before).trim();
  const rows = labels ? labels.split("\n") : [];
  const countStart = sample.vm.output().length;
  await sample.vm.interpret("System.print(Forms.Book.contacts.visibleRowIds().count)", {
    library: true,
  });
  expect(Number(sample.vm.output().slice(countStart).trim())).toBe(rows.length);
  return rows;
}

describe("Address Book: Store", () => {
  test("the Store-bound table follows accepted drafts, selection, undo, persistence and reload", async () => {
    const files = new Map<string, string>();
    const sample = await run(loadProject("address-book.wrench"), { files });
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(await addressBookLabels(sample)).toEqual([]);
      expect(sample.get("status", "text")).toBe("0 contacts · 0 note words");
      expect(sample.get("deleteButton", "enabled")).toBe(false);
      sample.modal("cancelButton", "Click", {}, "Card");
      await sample.fire("addButton", "Click");
      expect(await addressBookLabels(sample)).toEqual([]);
      sample.modal("okButton", "Click", {}, "Card");
      sample.modalDo(() => {
        sample.type("nameText", "value", "Ada");
        sample.type("emailText", "value", "invalid");
      });
      sample.modal("okButton", "Click", {}, "Card");
      sample.modalDo(() => sample.type("emailText", "value", ""));
      sample.modal("okButton", "Click", {}, "Card");
      await sample.fire("addButton", "Click");
      expect(await addressBookLabels(sample)).toEqual(["Ada"]);
      expect(sample.messages).toEqual(["A contact needs a name.", "An email needs an @."]);
      expect(sample.get("deleteButton", "enabled")).toBe(true);
      expect(sample.get("status", "text")).toBe("1 contacts · 0 note words");
      await sample.input("search", "missing");
      expect(await addressBookLabels(sample)).toEqual([]);
      await sample.input("search", "");
      expect(await addressBookLabels(sample)).toEqual(["Ada"]);
      sample.modalDo(() => sample.type("emailText", "value", "ada@lovelace.net"));
      sample.modal("okButton", "Click", {}, "Card");
      await sample.fire("editButton", "Click");
      const timeline = () =>
        sample.storeHistory("f_1", "t_rolodex") as {
          steps: { label: string }[];
          position: number;
          reset: { label: string } | null;
        };
      expect(timeline().steps.map((s) => s.label)).toEqual(["Add", "Edit contact"]);
      await sample.vm.interpret(storeHistorySource("f_1", "t_rolodex", "undo"), { library: true });
      expect(sample.vm.errors()).toEqual([]);
      expect(timeline().position).toBe(1);
      // persist: the save lands 400 ms after the last change.
      const save = sample.timers().find((t) => t.kind === "after");
      expect(save).toBeDefined();
      await sample.tick(save!.id);
      // Each record is saved with the stable id it carries on the wire.
      expect(JSON.parse(files.get("/Home/Documents/Contacts.json")!)).toEqual([
        {
          name: "Ada",
          phone: "",
          email: "",
          notes: "",
          id: expect.stringMatching(/^[a-z0-9]{8,}$/),
        },
      ]);
      // A second contact, then Delete removes the selected one.
      sample.modalDo(() => sample.type("nameText", "value", "Grace"));
      sample.modal("okButton", "Click", {}, "Card");
      await sample.fire("addButton", "Click");
      expect(await addressBookLabels(sample)).toEqual(["Ada", "Grace"]);
      await sample.fire("deleteButton", "Click");
      expect(await addressBookLabels(sample)).toEqual(["Ada"]);
      expect(sample.get("editButton", "enabled")).toBe(false);
      // Another program writes the file: the Store reloads and its history
      // starts over, saying so.
      await sample.writeFile(
        "/Home/Documents/Contacts.json",
        JSON.stringify([
          { name: "Grace", phone: "", email: "grace@navy.mil" },
          { name: "Ada", phone: "", email: "" },
        ]),
      );
      expect(sample.vm.errors()).toEqual([]);
      expect(await addressBookLabels(sample)).toEqual(["Grace", "Ada"]);
      expect(timeline().steps).toEqual([]);
      expect(timeline().reset?.label).toBe("Reloaded from Contacts.json");
      expect(sample.get("status", "text")).toBe("2 contacts · 0 note words");
    } finally {
      sample.vm.dispose();
    }
    // A fresh run reads the file back.
    const again = await run(loadProject("address-book.wrench"), { files });
    try {
      expect(again.vm.errors()).toEqual([]);
      expect(await addressBookLabels(again)).toEqual(["Grace", "Ada"]);
    } finally {
      again.vm.dispose();
    }
  });
});

describe("Reaction Test", () => {
  test("a Timers.after turns the light green; mouse and key events carry their values", async () => {
    const sample = await run(load("reaction-test.wrench"));
    // Reacting before green is too soon (and cancels the timer).
    await sample.fire("startButton", "Click");
    expect(sample.get("startButton", "enabled")).toBe(false);
    expect(sample.timers()).toHaveLength(1);
    const click = { button: "left", x: 12, y: 34 };
    await sample.fire("light", "MouseDown", click);
    expect(sample.get("result", "text")).toBe("Too soon!");
    expect(sample.timers()).toHaveLength(0);
    // Green, then a click: the handler saw the button and x/y.
    await sample.fire("startButton", "Click");
    const go = sample.timers()[0]!;
    expect(go.kind).toBe("after");
    await sample.tick(go.id);
    expect(sample.get("light", "background")).toBe("#00ff00");
    await sample.fire("light", "MouseDown", click);
    expect(String(sample.get("result", "text"))).toMatch(/^\d+ ms \(left click at 12, 34\)$/);
    // Green, then Space (e.key " ") through Form_KeyDown; other keys do nothing.
    await sample.fire("startButton", "Click");
    await sample.tick(sample.timers()[0]!.id);
    await sample.fire("Form", "KeyDown", { key: "a" });
    expect(sample.get("light", "background")).toBe("#00ff00");
    await sample.fire("Form", "KeyDown", { key: " " });
    expect(String(sample.get("result", "text"))).toMatch(/ms \(Space\)$/);
    expect(sample.get("startButton", "enabled")).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Countdown", () => {
  test("Dialog.prompt sets the count, Timers.every counts down, Dialog.show's answer goes again", async () => {
    const sample = await run(load("countdown.wrench"), {
      answers: ["2", "Again", "abc", null, null],
    });
    await sample.fire("startButton", "Click");
    expect(sample.get("readout", "text")).toBe("2");
    const tick = sample.timers()[0]!;
    await sample.tick(tick.id);
    expect(sample.get("readout", "text")).toBe("1");
    // Time's up → Dialog.show (answered Again) → asks again (answered "abc") → warns.
    await sample.tick(tick.id);
    expect(sample.timers()).toHaveLength(0);
    expect(sample.messages).toEqual([
      "? How many seconds?",
      "Time's up! Again?",
      "? How many seconds?",
      '"abc" is not a number of seconds.',
    ]);
    // Cancel (null) does nothing.
    await sample.fire("startButton", "Click");
    expect(sample.timers()).toHaveLength(0);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Analog Clock", () => {
  test("Paint draws the face, 60 ticks and three hands at the time Date.now() reads", async () => {
    const project = loadProject("analog-clock.wrench");
    const sample = await run(project);
    const drawn = await sample.paint("face", { width: 240, height: 240 });
    const kinds = drawn.map((c) => c.op);
    // One circle, 60 ticks, three hands, the hub.
    expect(kinds.filter((k) => k === "drawLine")).toHaveLength(63);
    expect(kinds.filter((k) => k === "drawCircle")).toHaveLength(2);
    // The harness's clock reads 10:08:30; the second hand points straight down.
    expect(sample.get("digital", "text")).toBe("10:08:30");
    const second = drawn.filter((c) => c.op === "drawLine").at(-1)!;
    if (second.op !== "drawLine") throw new Error("not a line");
    expect(second.paint.color).toBe(Color.rgb(255, 0, 0).toString());
    expect(Math.round(second.x1)).toBe(120);
    expect(second.y1).toBeGreaterThan(200);
    // Form_Load's Timers.every asks the canvas to repaint once a second.
    const [tick] = sample.timers();
    expect(tick).toMatchObject({ kind: "every", ms: 1000, enabled: true, formId: "f_1" });
    expect(await sample.tick(tick!.id)).toBe(0);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("20Q", () => {
  test("embeds the complete source catalogue without showing supported words", () => {
    const project = loadProject("20q.wrench");
    const catalogue = JSON.parse(
      new TextDecoder().decode(projectResource(project, "20q-catalog.json")!),
    );
    expect(catalogue.subjects).toHaveLength(8806);
    expect(catalogue.questions).toHaveLength(24924);
    expect(catalogue.evidence).toHaveLength(78890);
    expect(project.forms[0]!.doc.controls.map((control) => control.name)).toEqual([
      "heading",
      "intro",
      "progress",
      "question",
      "startButton",
      "yesButton",
      "noButton",
      "unsureButton",
      "againButton",
    ]);
  });

  test("questions narrow the catalogue, a correct guess wins, and Play Again resets", async () => {
    const project = loadProject("20q.wrench");
    const data = JSON.parse(new TextDecoder().decode(projectResource(project, "20q-play.json")!));
    const cat = data.subjects.findIndex(([name]: [string]) => name === "cat");
    const sample = await run(project);
    expect(sample.get("yesButton", "visible")).toBe(false);
    expect(await sample.fire("startButton", "Click")).toBe(0);
    for (let turn = 0; turn < 20; turn++) {
      const question = String(sample.get("question", "text"));
      let button: string;
      if (question.startsWith("My guess: "))
        button = question === "My guess: cat. Am I right?" ? "yesButton" : "noButton";
      else {
        const row = data.questions.find(([text]: [string]) => text === question);
        button = row[1].includes(cat)
          ? "yesButton"
          : row[2].includes(cat)
            ? "noButton"
            : "unsureButton";
      }
      expect(await sample.fire(button, "Click")).toBe(0);
      if (String(sample.get("question", "text")).includes("I got it")) break;
    }
    expect(String(sample.get("question", "text"))).toMatch(/I got it in \d+ questions!/);
    expect(sample.get("againButton", "visible")).toBe(true);
    expect(sample.get("yesButton", "visible")).toBe(false);
    expect(await sample.fire("againButton", "Click")).toBe(0);
    expect(sample.get("progress", "text")).toBe("Question 1 of 20");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  }, 30_000);

  test("Not sure skips a trait; rejected guesses and the 20-question limit end cleanly", async () => {
    const sample = await run(loadProject("20q.wrench"));
    await sample.fire("startButton", "Click");
    expect(await sample.fire("unsureButton", "Click")).toBe(0);
    expect(sample.get("progress", "text")).toBe("Question 2 of 20");
    for (let turn = 1; turn < 20; turn++) {
      const guessing = String(sample.get("question", "text")).startsWith("My guess: ");
      expect(await sample.fire(guessing ? "noButton" : "unsureButton", "Click")).toBe(0);
      if (sample.get("againButton", "visible") === true) break;
    }
    expect(sample.get("progress", "text")).toBe("Game over · 20 of 20 questions");
    expect(sample.get("question", "text")).toBe("You stumped me. I ran out of guesses!");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  }, 30_000);
});

describe("Serpent (desktop wallpaper and windowed app)", () => {
  test("desktop obstacles outside the board do not index its wall grid", async () => {
    const screen = await import("../../sdk/system/screen.ts");
    const obstacles = spyOn(screen, "obstacles").mockResolvedValue([
      { left: 900, top: 0, width: 100, height: 80, id: "off-right", kind: "window", window: null },
      { left: 0, top: 800, width: 80, height: 100, id: "off-bottom", kind: "icon", window: null },
    ]);
    try {
      const sample = await run(loadProject("serpent.wrench"));
      await sample.paint("desktopBoard", { width: 640, height: 480 });
      expect(sample.vm.errors()).toEqual([]);
      sample.vm.dispose();
    } finally {
      obstacles.mockRestore();
    }
  });

  test("one project registers both Serpent entries and paints the wallpaper toy", async () => {
    const project = loadProject("serpent.wrench");
    expect(project.project.app.kind).toBe("wallpaper");
    expect(
      project.project.app.entries.map((entry) => [entry.id, entry.kind, entry.startup]),
    ).toEqual([
      ["serpent", "wallpaper", "f_desk"],
      ["serpent-app", "app", "f_window"],
    ]);
    const sample = await run(project);
    const picture = await sample.paint("desktopBoard", { width: 640, height: 480 });
    expect(
      picture.some((command) => command.op === "drawText" && command.text === "SERPENT · SCORE 0"),
    ).toBe(true);
    expect(await sample.fire("Form", "KeyDown", { key: " " })).toBe(0);
    expect(
      (await sample.paint("desktopBoard", { width: 640, height: 480 })).some(
        (command) => command.op === "drawText" && command.text === "PAUSED",
      ),
    ).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("the windowed form uses a toolbar and status bar", async () => {
    const project = loadProject("serpent.wrench");
    const sample = await run({
      ...project,
      project: { ...project.project, startup: "f_window" },
    });
    expect(sample.get("scoreText", "text")).toBe("SCORE 0");
    expect(sample.get("restartButton", "iconName")).toBe("reload");
    await sample.paint("windowBoard", { width: 640, height: 420 });
    expect(await sample.fire("pauseButton", "Click")).toBe(0);
    expect(sample.get("pauseButton", "iconName")).toBe("play");
    expect(
      (await sample.paint("windowBoard", { width: 640, height: 420 })).some(
        (command) => command.op === "drawText" && command.text === "PAUSED",
      ),
    ).toBe(true);
    // A small board puts the right wall two steps away from the spawn.
    await sample.paint("windowBoard", { width: 100, height: 100 });
    const timer = sample.timers().find((entry) => entry.kind === "every");
    expect(timer?.ms).toBe(110);
    expect(await sample.tick(timer!.id)).toBe(0);
    expect(await sample.tick(timer!.id)).toBe(0);
    expect(sample.get("pauseButton", "tooltip")).toBe("New Game");
    expect(
      (await sample.paint("windowBoard", { width: 100, height: 100 })).some(
        (command) => command.op === "drawText" && command.text === "GAME OVER",
      ),
    ).toBe(true);
    expect(await sample.fire("pauseButton", "Click")).toBe(0);
    expect(sample.get("pauseButton", "tooltip")).toBe("Pause");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

test("Tetris draws a well and responds to drop, hold, pause and restart", async () => {
  const project = loadProject("tetris.wrench");
  expect(project.project.app.kind).toBe("app");
  expect(projectResource(project, "tetris-theme-a.mid")).toEqual(
    new Uint8Array(readFileSync(new URL("../../music/tetris-theme-a.mid", import.meta.url))),
  );
  const sample = await run(project);
  try {
    expect(sample.get("nextFrame", "title")).toBe("NEXT");
    expect(sample.get("holdFrame", "title")).toBe("HOLD");
    const picture = await sample.paint("board", { width: 260, height: 500 });
    expect(picture.some((command) => command.op === "drawLine")).toBe(true);
    expect(picture.some((command) => command.op === "drawText" && command.text === "NEXT")).toBe(
      false,
    );
    expect(
      (await sample.paint("nextCanvas", { width: 124, height: 66 })).some(
        (command) => command.op === "drawRect",
      ),
    ).toBe(true);
    expect(sample.get("newButton", "iconName")).toBe("reload");
    expect(sample.get("scoreText", "text")).toBe("SCORE 0");
    expect(await sample.fire("Form", "KeyDown", { key: "c" })).toBe(0);
    expect(await sample.fire("Form", "KeyDown", { key: " " })).toBe(0);
    expect(sample.get("scoreText", "text")).not.toBe("SCORE 0");
    expect(await sample.fire("pauseButton", "Click")).toBe(0);
    expect(sample.get("pauseButton", "iconName")).toBe("play");
    expect(
      (await sample.paint("board", { width: 420, height: 500 })).some(
        (command) => command.op === "drawText" && command.text === "PAUSED",
      ),
    ).toBe(true);
    expect(await sample.fire("newButton", "Click")).toBe(0);
    expect(sample.get("scoreText", "text")).toBe("SCORE 0");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

describe("Life and Warp (a made wallpaper and screensaver, G5)", () => {
  test("Life is a wallpaper that loads on the desktop's grid", async () => {
    const project = loadProject("life.wrench");
    expect(project.project.app.kind).toBe("wallpaper");
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
  test("Warp is a screensaver whose sky animates", async () => {
    const project = loadProject("warp.wrench");
    expect(project.project.app.kind).toBe("saver");
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("sky", "animate")).toBe(true);
    sample.vm.dispose();
  });
});

describe("Dinner Review (a Controls pack, F15.5)", () => {
  test("places Rating and Scale from the pack it imports; the form hears both", async () => {
    const project = loadProject("dinner-review.wrench");
    // Nothing of its own: both come from the pack.
    expect(project.userControls).toEqual([]);
    const sample = await run(project, sampleOptions("dinner-review.wrench"));
    expect(sample.vm.errors()).toEqual([]);
    const part = (unit: string, control: string) => `lib:${REVIEW_CONTROLS}#${unit}~${control}`;
    expect(sample.controlOf(part("u_card", "c_ratings"), "box", "title")).toBe("Food and service");
    expect(sample.controlOf(part("u_card", "c_room"), "box", "title")).toBe("Atmosphere");
    // Stored values reached each one before Load: service's value, noise's
    // forwarded caption and its value through its own setter.
    expect(sample.controlOf(part("u_rating", "c_service"), "score")).toBe("3 / 5");
    expect(sample.controlOf(part("u_rating", "c_service"), "score", "foreground")).toBe("#2463a6");
    expect(sample.controlOf(part("u_scale", "c_noise"), "captionLabel")).toBe("Noise");
    expect(sample.controlOf(part("u_scale", "c_noise"), "amount")).toBe("4");
    expect(sample.get("summary", "text")).toBe("Rate the food and the service.");
    expect(await sample.fire("c_star4~c_food", "Click")).toBe(0);
    expect(sample.get("summary", "text")).toBe("Food 4, service 3, noise 4");
    sample.vm.dispose();
  });
});

describe("Star Rating", () => {
  test("a UserControl placed twice: each is its own object, with its own stars", async () => {
    const project = loadProject("star-rating.wrench");
    expect(project.userControls.map((u) => u.doc.form.name)).toEqual(["Rating"]);
    expect(project.forms[0]!.doc.controls.filter((c) => c.type === "Rating").length).toBe(2);
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    // Each placed Rating is a run form of its own: `<UserControl>~<control>`,
    // its controls' ids suffixed the same way.
    const food = "u_rating~c_rating1";
    const service = "u_rating~c_rating2";
    // Service's stored value was set on its object before any Load, through
    // its own setter; the Changed that setter raises is not heard then.
    expect(sample.controlOf(food, "score")).toBe("0 / 5");
    expect(sample.controlOf(service, "score")).toBe("2 / 5");
    expect(sample.get("heard", "text")).toBe("Click a star.");
    // Its forwarded colour went straight to its score Label.
    expect(sample.controlOf(service, "score", "foreground")).toBe("accent");
    expect(sample.controlOf(food, "score", "foreground")).toBeNull();
    expect(await sample.fire("c_star3~c_rating1", "Click")).toBe(0);
    expect(sample.controlOf(food, "score")).toBe("3 / 5");
    expect(sample.controlOf(food, "star3", "foreground")).toBe("warning");
    expect(sample.controlOf(food, "star4", "foreground")).toBeNull();
    // The form heard it: one handler for both, e.source says which.
    expect(sample.get("heard", "text")).toBe("Food: 3 of 5");
    expect(await sample.fire("c_star5~c_rating2", "Click")).toBe(0);
    expect(sample.controlOf(service, "score")).toBe("5 / 5");
    expect(sample.get("heard", "text")).toBe("Service: 5 of 5");
    expect(sample.controlOf(food, "score")).toBe("3 / 5");
    sample.vm.dispose();
  });

  test("a form's code reaches a placed one's visible, enabled, size, tag, value and color", async () => {
    const project = loadProject("star-rating.wrench");
    const form = project.forms[0]!;
    const code = form.doc.code.replace(
      "class Form1 is Form {",
      `class Form1 is Form {
  onLoad(e) {
    food.visible = false
    service.enabled = false
    service.value = 4
    service.color = Color.danger
    foodLabel.text = "%(food.visible) %(service.enabled) %(service.value) %(service.color)"
    service.width = 180
    service.tag = {"seat": 4}
    serviceLabel.text = "%(food.width) %(service.width) %(service.height) %(service.tag["seat"]) %(food.tag)"
  }
`,
    );
    const variant: ProjectDoc = {
      ...project,
      forms: [
        {
          ...form,
          doc: {
            ...form.doc,
            form: { ...form.doc.form, handlers: { Load: "onLoad" } },
            code: `import "std/color" for Color\n${code}`,
          },
        },
      ],
    };
    const sample = await run(variant);
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("food", "visible")).toBe(false);
    expect(sample.get("service", "enabled")).toBe(false);
    expect(sample.controlOf("u_rating~c_rating2", "score")).toBe("4 / 5");
    expect(sample.get("foodLabel", "text")).toBe("false false 4 danger");
    // Its size and tag are the placing control's.
    expect(sample.get("serviceLabel", "text")).toBe("200 180 40 4 null");
    // Set from code (not a stored value), its Changed is raised: queued, it
    // is heard once Load has run.
    expect(sample.get("heard", "text")).toBe("Service: 4 of 5");
    sample.vm.dispose();
  });

  test("a UserControl inside another: the inner one loads first, the form last", async () => {
    const project = loadProject("star-rating.wrench");
    const rating = project.userControls[0]!;
    const loads = (name: string) => `import "system/dialog" for Dialog
import "gui/form" for FormLoadEvent

class ${name} is ${name === "Form1" ? "Form" : "UserControl"} {
  onLoad(e as FormLoadEvent) { Dialog.alert("${name}") }
}
`;
    const pair = {
      id: "u_pair",
      doc: {
        form: { name: "Pair", text: "", width: 200, height: 40, handlers: { Load: "onLoad" } },
        controls: [
          { ...project.forms[0]!.doc.controls[1]!, id: "c_inner", name: "inner", x: 0, y: 0 },
        ],
        menus: [],
        code: loads("Pair"),
      },
    };
    const form = project.forms[0]!;
    const nested: ProjectDoc = {
      ...project,
      forms: [
        {
          id: form.id,
          doc: {
            ...form.doc,
            form: { ...form.doc.form, handlers: { Load: "onLoad" } },
            controls: [
              ...form.doc.controls,
              { ...form.doc.controls[1]!, id: "c_pair", type: "Pair", name: "pair", y: 120 },
            ],
            code: `import "gui/form" for Form\n${loads("Form1")}`,
          },
        },
      ],
      userControls: [
        {
          ...rating,
          doc: {
            ...rating.doc,
            form: { ...rating.doc.form, handlers: { Load: "onLoad" } },
            code: rating.doc.code
              .replace("  stars_ {", '  onLoad(e) { Dialog.alert("Rating") }\n\n  stars_ {')
              .replace(
                'import "std/color" for Color',
                'import "std/color" for Color\nimport "system/dialog" for Dialog',
              ),
          },
        },
        pair,
      ],
    };
    const sample = await run(nested);
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.messages).toEqual(["Rating", "Rating", "Rating", "Pair", "Form1"]);
    // The Rating inside the Pair is its own instance too.
    expect(await sample.fire("c_star2~c_inner~c_pair", "Click")).toBe(0);
    expect(sample.controlOf("u_rating~c_inner~c_pair", "score")).toBe("2 / 5");
    expect(sample.controlOf("u_rating~c_rating1", "score")).toBe("0 / 5");
    sample.vm.dispose();
  });
});

describe("Reversi", () => {
  test("opens with four discs, accepts a legal move, lets White reply, and resets", async () => {
    const sample = await run(loadProject("reversi.wrench"));
    expect(sample.get("scoreText", "text")).toBe("Black 2    White 2");
    expect(sample.get("statusText", "text")).toBe("Black to move");
    // D3 flips D4. An occupied or non-flipping square is ignored.
    await sample.fire("board", "MouseDown", { x: 4, y: 4, button: "left" });
    expect(sample.get("scoreText", "text")).toBe("Black 2    White 2");
    await sample.fire("board", "MouseDown", { x: 3 * 40.5 + 20, y: 2 * 40.5 + 20, button: "left" });
    expect(sample.get("scoreText", "text")).toBe("Black 4    White 1");
    expect(sample.get("statusText", "text")).toBe("White thinking...");
    const reply = sample.timers().find((timer) => timer.ms === 350);
    expect(reply).toBeDefined();
    await sample.tick(reply!.id);
    expect(sample.get("statusText", "text")).toBe("Black to move");
    expect(sample.get("scoreText", "text")).not.toBe("Black 4    White 1");
    await sample.fire("newButton", "Click");
    expect(sample.get("scoreText", "text")).toBe("Black 2    White 2");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Mines", () => {
  test("desktop and window share a first-click-safe field and flag controls", async () => {
    const project = loadProject("mines.wrench");
    expect(project.project.app.entries.map((entry) => [entry.id, entry.kind])).toEqual([
      ["mines", "wallpaper"],
      ["mines-app", "app"],
    ]);
    const desktop = await run({
      ...project,
      project: { ...project.project, startup: "f_desktop" },
    });
    await desktop.paint("desktopBoard", { width: 640, height: 480 });
    await desktop.fire("desktopBoard", "MouseDown", { x: 300, y: 200, button: "left" });
    expect(desktop.vm.errors()).toEqual([]);
    desktop.vm.dispose();

    const windowed = await run({
      ...project,
      project: { ...project.project, startup: "f_window" },
    });
    await windowed.paint("board", { width: 640, height: 420 });
    await windowed.fire("board", "MouseDown", { x: 100, y: 100, button: "left" });
    expect(String(windowed.get("counter", "text"))).toContain("playing");
    await windowed.fire("newButton", "Click");
    expect(String(windowed.get("counter", "text"))).toContain("fresh");
    expect(windowed.vm.errors()).toEqual([]);
    windowed.vm.dispose();
  });
});

describe("Arkanoid", () => {
  test("both launch targets paint, launch, move the paddle, and pause", async () => {
    const project = loadProject("arkanoid.wrench");
    const desktop = await run({
      ...project,
      project: { ...project.project, startup: "f_desktop" },
    });
    await desktop.paint("desktopBoard", { width: 640, height: 480 });
    await desktop.fire("desktopBoard", "MouseMove", { x: 320, y: 300 });
    await desktop.fire("desktopBoard", "MouseDown", { x: 320, y: 300, button: "left" });
    await desktop.frame("desktopBoard", 0.016, { width: 640, height: 480 });
    expect(desktop.vm.errors()).toEqual([]);
    desktop.vm.dispose();

    const windowed = await run({
      ...project,
      project: { ...project.project, startup: "f_window" },
    });
    const painted = await windowed.paint("board", { width: 640, height: 420 });
    expect(painted.filter((command) => command.op === "drawRect").length).toBeGreaterThan(40);
    await windowed.fire("board", "MouseDown", { x: 320, y: 300, button: "left" });
    await windowed.frame("board", 0.016, { width: 640, height: 420 });
    await windowed.fire("pauseButton", "Click");
    expect(windowed.get("pauseButton", "text")).toBe("Resume");
    expect(windowed.vm.errors()).toEqual([]);
    windowed.vm.dispose();
  });
});

describe("Invaders", () => {
  test("paints the fleet, fires one shot, and updates on both targets", async () => {
    const project = loadProject("invaders.wrench");
    const desktop = await run({
      ...project,
      project: { ...project.project, startup: "f_desktop" },
    });
    const picture = await desktop.paint("desktopBoard", { width: 640, height: 480 });
    expect(picture.filter((command) => command.op === "drawRect").length).toBeGreaterThan(100);
    await desktop.fire("desktopBoard", "MouseMove", { x: 320, y: 300 });
    await desktop.fire("desktopBoard", "MouseDown", { x: 320, y: 300, button: "left" });
    await desktop.frame("desktopBoard", 0.016, { width: 640, height: 480 });
    // The first bomb is spawned after 0.9 s; that path selects an alien.
    for (let i = 0; i < 30; i++)
      await desktop.frame("desktopBoard", 0.033, { width: 640, height: 480 });
    expect(desktop.vm.errors()).toEqual([]);
    desktop.vm.dispose();

    const windowed = await run({
      ...project,
      project: { ...project.project, startup: "f_window" },
    });
    await windowed.paint("board", { width: 640, height: 420 });
    await windowed.fire("fireButton", "Click");
    await windowed.frame("board", 0.016, { width: 640, height: 420 });
    expect(windowed.get("scoreText", "text")).toBe("Score 0 · Lives 3");
    expect(windowed.vm.errors()).toEqual([]);
    windowed.vm.dispose();
  });
});

describe("Chomp", () => {
  test("both targets paint pellets and ghosts; movement, pause, and restart run", async () => {
    const project = loadProject("chomp.wrench");
    const desktop = await run({
      ...project,
      project: { ...project.project, startup: "f_desktop" },
    });
    const picture = await desktop.paint("desktopBoard", { width: 640, height: 480 });
    expect(picture.filter((command) => command.op === "drawCircle").length).toBe(3);
    await desktop.fire("Form", "KeyDown", { key: "ArrowRight" });
    await desktop.frame("desktopBoard", 0.016, { width: 640, height: 480 });
    await desktop.fire("Form", "KeyDown", { key: " " });
    expect(desktop.vm.errors()).toEqual([]);
    desktop.vm.dispose();

    const windowed = await run({
      ...project,
      project: { ...project.project, startup: "f_window" },
    });
    await windowed.paint("board", { width: 640, height: 420 });
    await windowed.fire("pauseButton", "Click");
    expect(windowed.get("pauseButton", "text")).toBe("Resume");
    await windowed.fire("newButton", "Click");
    expect(windowed.get("pauseButton", "text")).toBe("Pause");
    expect(windowed.vm.errors()).toEqual([]);
    windowed.vm.dispose();
  });
});

describe("Walls", () => {
  test("both targets spawn balls, switch direction, and grow a wall", async () => {
    const project = loadProject("walls.wrench");
    const desktop = await run({
      ...project,
      project: { ...project.project, startup: "f_desktop" },
    });
    const picture = await desktop.paint("desktopBoard", { width: 640, height: 480 });
    expect(picture.filter((command) => command.op === "drawCircle")).toHaveLength(2);
    await desktop.fire("Form", "KeyDown", { key: " " });
    await desktop.fire("desktopBoard", "MouseDown", { x: 300, y: 240, button: "left" });
    await desktop.frame("desktopBoard", 0.016, { width: 640, height: 480 });
    expect(desktop.vm.errors()).toEqual([]);
    desktop.vm.dispose();

    const windowed = await run({
      ...project,
      project: { ...project.project, startup: "f_window" },
    });
    await windowed.paint("board", { width: 640, height: 420 });
    await windowed.fire("directionButton", "Click");
    expect(windowed.get("directionButton", "text")).toBe("Horizontal");
    await windowed.fire("board", "MouseDown", { x: 300, y: 240, button: "left" });
    await windowed.frame("board", 0.016, { width: 640, height: 420 });
    expect(windowed.vm.errors()).toEqual([]);
    windowed.vm.dispose();
  });
});

describe("Asteroids", () => {
  test("starts with four rocks; thrust, fire, hyperspace, pause, and reset run", async () => {
    const sample = await run(loadProject("asteroids.wrench"));
    const picture = await sample.paint("board", { width: 640, height: 420 });
    expect(picture.filter((command) => command.op === "drawLine").length).toBeGreaterThan(30);
    await sample.fire("Form", "KeyDown", { key: "ArrowUp" });
    await sample.fire("Form", "KeyDown", { key: " " });
    await sample.frame("board", 0.016, { width: 640, height: 420 });
    await sample.fire("Form", "KeyUp", { key: "ArrowUp" });
    await sample.fire("Form", "KeyDown", { key: "Shift" });
    // Hyperspace intentionally has a 10% chance to kill the ship. Start a
    // fresh game before asserting pause so either outcome tests the same path.
    expect(sample.vm.errors()).toEqual([]);
    await sample.fire("newButton", "Click");
    await sample.fire("pauseButton", "Click");
    expect(sample.get("pauseButton", "text")).toBe("Resume");
    await sample.fire("newButton", "Click");
    expect(sample.get("scoreText", "text")).toBe("SCORE 0   LIVES 3   LEVEL 1");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Pinball", () => {
  test("charges and launches a ball, moves both flippers, and starts a new game", async () => {
    const sample = await run(loadProject("pinball.wrench"));
    const table = await sample.paint("board", { width: 360, height: 600 });
    expect(table.filter((command) => command.op === "drawLine").length).toBeGreaterThan(8);
    expect(sample.get("scoreText", "text")).toBe("SCORE 0    BALL 1 / 3");
    await sample.fire("Form", "KeyDown", { key: " " });
    await sample.frame("board", 0.3, { width: 360, height: 600 });
    await sample.fire("Form", "KeyUp", { key: " " });
    await sample.fire("Form", "KeyDown", { key: "ArrowLeft" });
    await sample.fire("Form", "KeyDown", { key: "ArrowRight" });
    await sample.frame("board", 0.016, { width: 360, height: 600 });
    await sample.fire("Form", "KeyUp", { key: "ArrowLeft" });
    await sample.fire("Form", "KeyUp", { key: "ArrowRight" });
    await sample.fire("newButton", "Click");
    expect(sample.get("scoreText", "text")).toBe("SCORE 0    BALL 1 / 3");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Minesweeper", () => {
  // The squares are the controls code made (Button.new()), in the order made.
  const cellsOf = (sample: { controls(form: string): string[] }) =>
    sample.controls("Minesweeper").filter((id) => id.startsWith("rt_"));

  test("Form_Load makes a 9 × 9 board with Button.new(); the first click is safe", async () => {
    const sample = await run(loadProject("minesweeper.wrench"));
    expect(sample.vm.errors()).toEqual([]);
    const cells = cellsOf(sample);
    expect(cells).toHaveLength(81);
    // Laid out 26 px apart, and visible as made.
    expect([sample.get(cells[10]!, "left"), sample.get(cells[10]!, "top")]).toEqual([36, 106]);
    expect(sample.get(cells[80]!, "visible")).toBe(true);
    expect(sample.get("mines", "text")).toBe("Mines: 10");
    await sample.fire(cells[40]!, "Click");
    expect(sample.get(cells[40]!, "enabled")).toBe(false);
    expect(sample.get(cells[40]!, "text")).not.toBe("*");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("right-click (or Shift) flags; a flagged square does not open; a mine ends it", async () => {
    const sample = await run(loadProject("minesweeper.wrench"));
    const cells = cellsOf(sample);
    await sample.fire(cells[0]!, "Click");
    const closed = cells.filter((id) => sample.get(id, "enabled") === true);
    // A right press flags; a click on a flagged square does not open it.
    await sample.fire(closed[0]!, "MouseDown", { button: "right", x: 3, y: 3 });
    expect(sample.get(closed[0]!, "text")).toBe("F");
    expect(sample.get("mines", "text")).toBe("Mines: 9");
    await sample.fire(closed[0]!, "Click");
    expect(sample.get(closed[0]!, "enabled")).toBe(true);
    // A Shift-click takes the flag back.
    await sample.fire(closed[0]!, "Click", { shift: true });
    expect(sample.get("mines", "text")).toBe("Mines: 10");
    for (const id of closed) {
      if (sample.get(id, "enabled") !== true) continue;
      await sample.fire(id, "Click");
      if (String(sample.get("status", "text")).startsWith("Boom")) break;
    }
    expect(sample.get("status", "text")).toBe("Boom! Click New Game to try again.");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("the level buttons share levelClick: a bigger board adds squares, a smaller removes them", async () => {
    const project = loadProject("minesweeper.wrench");
    const levels = project.forms[0]!.doc.controls.filter((c) => c.props.group === "levels");
    expect(levels.map((c) => c.handlers)).toEqual([
      { Click: "levelClick" },
      { Click: "levelClick" },
      { Click: "levelClick" },
    ]);
    const sample = await run(project);
    await sample.fire("expert", "Click");
    expect(cellsOf(sample)).toHaveLength(225);
    expect(sample.get("mines", "text")).toBe("Mines: 40");
    expect(String(sample.get("expert", "font"))).toContain("bold");
    expect(String(sample.get("beginner", "font"))).not.toContain("bold");
    await sample.fire("intermediate", "Click");
    expect(cellsOf(sample)).toHaveLength(144);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  }, 30_000);
});

describe("Drag and Drop", () => {
  test("fruit moves between the lists by its dragData; Drop decides; the note moves; files list", async () => {
    const doc = load("drag-and-drop.wrench");
    expect(doc.form.allowDrop).toBe(true);
    const byName = (name: string) => doc.controls.find((c) => c.name === name)!;
    for (const name of ["fruit", "basket", "sticker"])
      expect(byName(name).props.draggable).toBe(true);
    for (const name of ["fruit", "basket", "files"])
      expect(byName(name).props.allowDrop).toBe(true);
    expect(byName("fruit").props.dropFilter).toBe("widgets");
    expect(byName("files").props.dropFilter).toBe("files");
    const sample = await run(doc);
    const ref = (name: string) => (name === "Form" ? formArg("f_1") : sample.ref(name));
    // What a drag's target hears: the source, what it carries, no files.
    const from = (source: string) => {
      const data = sample.get(source, "dragData");
      return { x: 300, y: 250, dragSource: ref(source), data, paths: [] };
    };
    // Banana, pressed and dragged into the Basket.
    sample.type("fruit", "selectedIndex", 1);
    await sample.fire("fruit", "DragStart", { x: 5, y: 5, serial: 1 });
    expect(sample.get("fruit", "dragData")).toBe("Banana");
    await sample.fire("basket", "DragOver", { ...from("fruit"), state: "enter" });
    expect(sample.get("basket", "background")).toBe("#fff3b0");
    expect(sample.get("status", "text")).toBe("Drop Banana in basket");
    await sample.fire("basket", "Drop", from("fruit"));
    await sample.fire("fruit", "DragEnd", { dropped: true, target: ref("basket") });
    expect(sample.get("basket", "background")).toBe(null);
    expect(sample.get("basket", "options")).toBe("Banana");
    expect(sample.get("fruit", "options")).toBe("Apple\nCherry\nGrape\nMango\nPear");
    expect(sample.get("status", "text")).toBe("Moved Banana to basket");
    // Apple back over its own list (no highlight), then dropped on it: the
    // Drop handler declines, so it stays put.
    sample.type("fruit", "selectedIndex", 0);
    await sample.fire("fruit", "DragStart", { x: 5, y: 5, serial: 2 });
    await sample.fire("fruit", "DragOver", { ...from("fruit"), state: "enter" });
    expect(sample.get("fruit", "background")).toBe(null);
    await sample.fire("fruit", "Drop", from("fruit"));
    await sample.fire("fruit", "DragEnd", { dropped: true, target: ref("fruit") });
    expect(sample.get("fruit", "options")).toBe("Apple\nCherry\nGrape\nMango\nPear");
    // Nothing picked: DragStart stops the drag.
    sample.type("basket", "selectedIndex", null);
    await sample.fire("basket", "DragStart", { x: 5, y: 5, serial: 3 });
    expect(sample.prevented).toEqual([3]);
    // The note, dropped on the form at 300,250 and then on the Basket at 10,10.
    await sample.fire("Form", "Drop", from("sticker"));
    expect([sample.get("sticker", "left"), sample.get("sticker", "top")]).toEqual([245, 235]);
    await sample.fire("basket", "Drop", { ...from("sticker"), x: 10, y: 10 });
    expect([sample.get("sticker", "left"), sample.get("sticker", "top")]).toEqual([145, 33]);
    expect(sample.get("basket", "options")).toBe("Banana");
    // Files from Filer: on the form and on the Files list.
    const files = (paths: string[]) => ({ x: 1, y: 1, dragSource: null, data: null, paths });
    await sample.fire("Form", "Drop", files(["/Home/Documents/a.txt", "/Home/b.png"]));
    expect(sample.get("files", "options")).toBe("/Home/Documents/a.txt\n/Home/b.png");
    expect(sample.get("status", "text")).toBe("2 files dropped");
    await sample.fire("files", "Drop", files(["/Home/c.txt"]));
    expect(sample.get("status", "text")).toBe("1 file dropped");
    expect(sample.get("files", "options")).toBe("/Home/Documents/a.txt\n/Home/b.png\n/Home/c.txt");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Contacts library and Address Book", () => {
  test("the library runs on its own and lists its contacts", async () => {
    const files = new Map([
      ["/Home/Documents/Contacts.json", JSON.stringify([{ name: "Ada", phone: "555-0101" }])],
    ]);
    const sample = await run(loadProject("contacts-library.wrench"), { files });
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("cards", "options")).toBe("Ada — 555-0101");
    sample.vm.dispose();
  });

  test("a missing library stops the run at its import", async () => {
    await expect(
      startTestRun(loadProject("address-book.wrench"), {
        file: "/Home/Documents/Address Book.wrench",
      }),
    ).rejects.toThrow("There is no project at /Home/Library/Wrench/Libraries/Contacts.wrench");
  });
});

describe("Signature (an add-in, F12.3)", () => {
  test("signs another project through Wrench's verbs: open, add, set, insert, run", async () => {
    const { createProjectStore } = await import("./project-store.ts");
    const verbs = await import("./verbs.ts");
    const target = createProjectStore(parseProject(""));
    const told: string[] = [];
    const sample = await run(loadProject("signature.wrench"), {
      apps: (app, verb, args) => {
        const a = args as Record<string, never>;
        told.push(`${app}.${verb}`);
        if (app !== "wrench") throw new Error(`UNKNOWN_APP: ${app}`);
        if (verb === "open") return a.path;
        if (verb === "addControl") return verbs.addControl(target, a);
        if (verb === "setProperty") return verbs.setProperty(target, a);
        if (verb === "insertCode") return verbs.insertCode(target, a);
        if (verb === "run") return null;
        throw new Error(`UNKNOWN_VERB: ${verb}`);
      },
    });
    expect(sample.vm.errors()).toEqual([]);
    // Nothing chosen: it says so and tells Wrench nothing.
    expect(await sample.fire("signButton", "Click")).toBe(0);
    expect(sample.get("status", "text")).toBe("Choose a project to sign.");
    expect(told).toEqual([]);

    sample.type("pathText", "value", "/Home/Documents/Book.wrench");
    sample.type("authorText", "value", "Ada");
    expect(await sample.fire("signButton", "Click")).toBe(0);
    expect(told).toEqual([
      "wrench.open",
      "wrench.addControl",
      "wrench.setProperty",
      "wrench.setProperty",
      "wrench.insertCode",
    ]);
    expect(sample.get("status", "text")).toBe("Signed.");
    const form = target.storeOf(target.forms.get()[0]!.id)!;
    const label = form.doc.get().controls[0]!;
    expect(label.name).toBe("text1");
    expect(label.props.text).toBe("Made by Ada on 2003-09-23");
    expect(label.width).toBe(300);
    expect(form.code.get().split("\n")[0]).toBe("// Made by Ada on 2003-09-23.");
    // Each is a step of that project's own history.
    expect(form.history.timeline().steps.map((s) => s.label)).toContain("Add text1");
    sample.vm.dispose();
  });

  test("a refusal from Wrench is shown, not thrown", async () => {
    const sample = await run(loadProject("signature.wrench"), {
      apps: () => {
        throw new Error("BAD_ARGS: There is no project at /nope.wrench.");
      },
    });
    sample.type("pathText", "value", "/nope.wrench");
    expect(await sample.fire("signButton", "Click")).toBe(0);
    expect(String(sample.get("status", "text"))).toContain("There is no project at /nope.wrench.");
    sample.vm.dispose();
  });
});

describe("Ledger (a Sheet document app, G7.5)", () => {
  test("a new ledger is a budget; formulas are worked out in Wren; edits set the document", async () => {
    const PATH = "/Home/Documents/Ledger/Home.ledger";
    const files = new Map([[PATH, ""]]);
    const sample = await run(loadProject("ledger.wrench"), { files, documentPath: PATH });
    expect(sample.vm.errors()).toEqual([]);
    const doc = sample.document()!;
    // An empty file that is no draft stays empty.
    expect(doc.value).toEqual({});
    sample.vm.dispose();

    const starter = {
      A1: "Item",
      B1: "Amount",
      A2: "Rent",
      B2: "1200",
      A3: "Food",
      B3: "450",
      A6: "Total",
      B6: "=SUM(B2:B5)",
      C2: "=B2*12",
      C3: "=AVERAGE(B2:B3) + c2/0",
      D1: "=D1",
    };
    files.set(PATH, JSON.stringify(starter));
    const ledger = await run(loadProject("ledger.wrench"), { files, documentPath: PATH });
    expect(ledger.vm.errors()).toEqual([]);
    expect(ledger.get("sheet", "editable")).toBe(true);
    // What each cell shows, as Export ▸ CSV writes it: the formulas worked
    // out in Wren, an error and a cycle said so.
    expect(await ledger.exportAs("csv", starter)).toBe(
      "Item,Amount,,#CYCLE\nRent,1200,14400,\nFood,450,#ERR,\n,,,\n,,,\nTotal,1650,,\n",
    );
    expect(ledger.get("status", "text")).toBe("Total $1,650.00");

    // A cell typed: the document has it, and the total follows.
    expect(
      await ledger.fire("sheet", "CellCommit", { position: { col: 2, row: 4 }, text: "120" }),
    ).toBe(0);
    expect((ledger.document()!.value as Record<string, string>).B4).toBe("120");
    expect(ledger.get("status", "text")).toBe("Total $1,770.00");
    expect(JSON.parse(files.get(PATH)!).B4).toBe("120");

    // Export ▸ CSV: what each cell shows.
    const csv = await ledger.exportAs("csv", {
      A1: "Item",
      B1: "Amount",
      A2: "Rent, flat",
      B2: "5",
      B3: "=B2*2",
    });
    expect(csv).toBe('Item,Amount\n"Rent, flat",5\n,10\n');
    ledger.vm.dispose();
  });
});

describe("Sketchbook (an Artboard and a Painter canvas, G7.6)", () => {
  test("a stroke is one step of the document; Fill is the paper; Export ▸ SVG", async () => {
    const PATH = "/Home/Library/Sketchbook/Drafts/Untitled sketch.sketch";
    const files = new Map([[PATH, ""]]);
    const sample = await run(loadProject("sketchbook.wrench"), { files, documentPath: PATH });
    expect(sample.vm.errors()).toEqual([]);
    const doc = sample.document()!;
    const value = () => doc.value as Record<string, Record<string, unknown>>;
    expect(value().page).toEqual({ width: 400, height: 280, paper: "#fffdf7" });
    expect(sample.get("status", "text")).toBe("400 × 280, 0 strokes, 0 shapes");
    const mouse = (event: string, x: number, y: number) =>
      sample.fire("pad", event, { button: "left", x, y });
    // (A press and a release: a one-point stroke. A synthetic move would
    // reach the Artboard's handle check, which measures the real layout.)
    expect(await mouse("MouseDown", 10, 10)).toBe(0);
    expect(await mouse("MouseUp", 10, 10)).toBe(0);
    expect(value().k1).toMatchObject({ color: "#1d3557", width: 3, points: [10, 10] });
    expect(sample.get("status", "text")).toBe("400 × 280, 1 strokes, 0 shapes");
    // The fill tool fills the paper.
    expect(await sample.fire("fillButton", "Click")).toBe(0);
    expect(await mouse("MouseDown", 50, 50)).toBe(0);
    expect(value().page!.paper).toBe("#1d3557");
    const svg = String(await sample.exportAs("svg", value()));
    expect(svg).toContain("<svg");
    expect(svg).toContain("#1d3557");
    sample.vm.dispose();
  });
});

describe("Flashcards (a Slide player document app, G7.8)", () => {
  test("a new deck has its cards; New, typing and Delete set the document", async () => {
    const PATH = "/Home/Library/Flashcards/Drafts/Untitled deck.cards";
    const files = new Map([[PATH, ""]]);
    const sample = await run(loadProject("flashcards.wrench"), { files, documentPath: PATH });
    expect(sample.vm.errors()).toEqual([]);
    const doc = sample.document()!;
    const cards = () => doc.value as Record<string, { q: string; a: string; n: number }>;
    expect(Object.keys(cards()).sort()).toEqual(["c1", "c2", "c3"]);
    expect(sample.get("status", "text")).toBe("3 cards");
    expect(sample.get("questionText", "value")).toBe("What is the capital of France?");
    expect(await sample.fire("newButton", "Click")).toBe(0);
    expect(cards().c4).toEqual({ q: "Question", a: "Answer", n: 4 });
    expect(sample.get("status", "text")).toBe("4 cards");
    sample.type("questionText", "value", "Who wrote Wren?");
    expect(await sample.fire("questionText", "Input")).toBe(0);
    expect(cards().c4!.q).toBe("Who wrote Wren?");
    expect(await sample.fire("deleteButton", "Click")).toBe(0);
    expect(Object.keys(cards()).sort()).toEqual(["c1", "c2", "c3"]);
    sample.vm.dispose();
  });
});

describe("Consolidated Tasks", () => {
  function controls(sample: TestRun) {
    const all = <T extends WidgetNode>(of: abstract new (...a: never[]) => T): T[] => {
      const out: T[] = [];
      const walk = (node: WidgetNode) => {
        if (node instanceof of) out.push(node as T);
        node.childNodes.forEach(walk);
      };
      walk(sample.windows[0]!.window);
      return out;
    };
    return {
      all,
      status: () =>
        all(Text)
          .find((t) => t.getText().includes("done today"))!
          .getText(),
    };
  }
  for (const code of [false, true]) {
    test(`${code ? "code" : "form"}: tasks and habits, clear, undo and persistence`, async () => {
      const files = new Map<string, string>();
      const sample = await run(loadProject(code ? "tasks-code.wrench" : "tasks-form.wrench"), {
        files,
      });
      try {
        const ui = code ? controls(sample) : null;
        const status = () => (ui ? ui.status() : sample.get("status", "text"));
        const add = async (text: string, recurring = false) => {
          if (ui) {
            const entry = ui.all(Input)[0]!;
            const habit = ui.all(Checkbox)[0]!;
            if (habit.isChecked() !== recurring) await sample.click(habit);
            await sample.emit({ type: "input", id: entry.id, value: text });
            await sample.emit({
              type: "key",
              id: entry.id,
              kind: "down",
              key: "Enter",
              code: "Enter",
              repeat: false,
              composing: false,
              modifiers: { shift: false, alt: false, ctrl: false, meta: false },
            });
          } else {
            sample.type("recurring", "checked", recurring);
            await sample.input("entry", text);
            await sample.fire("entry", "KeyDown", { key: "Enter" });
          }
        };
        const check = async (index: number) => {
          if (ui) await sample.click(ui.all(Checkbox)[index + 1]!);
          else await sample.click(sample.rows("list")[index]!.doneBox!);
        };
        const menu = async (label: string) => {
          if (ui) {
            sample.windows[0]!.window.getMenu()!
              .items()
              .find((m) => m.getText() === label)!
              .click();
            await tick();
            await tick();
          } else {
            await sample.menu(`${label.toLowerCase()}Menu`);
          }
        };
        expect(status()).toBe("0 of 0 done today · Local");
        const menus = ui ? menuRows(sample.windows[0]!.window.getMenu()!) : sample.menuRows();
        expect(menus.map((m) => m.label)).toEqual([
          "Undo",
          "Redo",
          "Share Tasks…",
          "Leave Sharing",
          "Join Tasks…",
        ]);
        await add("  Buy milk  ");
        await add("Stretch", true);
        await add("   ");
        expect(status()).toBe("0 of 2 done today · Local");
        await check(0);
        await check(1);
        expect(status()).toBe("2 of 2 done today · Local");
        if (ui) await sample.click(ui.all(Button).find((b) => b.getText() === "Clear Done")!);
        else await sample.click("clearButton");
        expect(status()).toBe("1 of 1 done today · Local");
        await menu("Undo");
        expect(status()).toBe("2 of 2 done today · Local");
        await menu("Redo");
        expect(status()).toBe("1 of 1 done today · Local");
        if (ui) expect(ui.all(Text).some((t) => t.getText() === "1 day streak")).toBe(true);
        else expect(sample.get(sample.rows("list")[0]!.detail!, "text")).toBe("1 day streak");
        for (const timer of sample.timers().filter((t) => t.kind === "after"))
          await sample.tick(timer.id);
        const saved = JSON.parse(files.get("/Home/Documents/Tasks.json")!);
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ text: "Stretch", recurring: true, days: ["2003-09-23"] });
        expect(sample.vm.errors()).toEqual([]);
        const reopened = await run(loadProject(code ? "tasks-form.wrench" : "tasks-code.wrench"), {
          files,
        });
        expect(code ? reopened.get("status", "text") : controls(reopened).status()).toBe(
          "1 of 1 done today · Local",
        );
        reopened.vm.dispose();
      } finally {
        sample.vm.dispose();
      }
    });
  }
});

test("Address Book: search notes, cancel/edit dialog, import/export and multipage printing", async () => {
  const contacts = Array.from({ length: 12 }, (_, i) => ({
    name: `Person ${i}`,
    phone: "555-0100",
    email: "p@example.com",
    notes: i === 0 ? "Dinner friend" : "",
  }));
  const files = new Map([["/Home/Documents/import.json", JSON.stringify(contacts)]]);
  const sample = await run(loadProject("address-book.wrench"), {
    files,
    answers: ["/Home/Documents/import.json", "/Home/Documents/export.json"],
  });
  try {
    const fileMenu = sample.menuRows().find((m) => m.label === "File")!;
    expect((await sourceRows(fileMenu.items!)).map((m) => m.label)).toEqual(
      expect.arrayContaining(["Print Contact", "Print Directory"]),
    );
    await sample.menu("fileOpen");
    expect(await addressBookLabels(sample)).toHaveLength(12);
    await sample.input("search", "DINNER");
    expect(await addressBookLabels(sample)).toEqual(["Person 0"]);
    await sample.input("search", "Person 11");
    expect(await addressBookLabels(sample)).toEqual(["Person 11"]);
    await sample.fire("contacts", "KeyDown", { key: "Home" });
    expect(sample.get("editButton", "enabled")).toBe(true);
    sample.modalDo(() => expect(sample.get("nameText", "value")).toBe("Person 11"));
    sample.modal("cancelButton", "Click", {}, "Card");
    await sample.fire("editButton", "Click");
    await sample.input("search", "");
    await sample.fire("contacts", "KeyDown", { key: "Home" });
    sample.modalDo(() => sample.type("nameText", "value", "Discard me"));
    sample.modal("cancelButton", "Click", {}, "Card");
    await sample.fire("editButton", "Click");
    expect((await addressBookLabels(sample))[0]).toBe("Person 0");
    sample.modalDo(() => {
      sample.type("nameText", "value", "Ada");
      sample.type("notesText", "value", "Dinner friend and programmer");
    });
    sample.modal("okButton", "Click", {}, "Card");
    await sample.fire("editButton", "Click");
    expect((await addressBookLabels(sample))[0]).toBe("Ada");
    expect(sample.get("status", "text")).toBe("12 contacts · 4 note words");
    await sample.menu("fileSave");
    expect(JSON.parse(files.get("/Home/Documents/export.json")!)[0].name).toBe("Ada");
    await sample.menu("printDirectory");
    expect(sample.printed).toHaveLength(1);
    expect(sample.printed[0]!.pages).toHaveLength(2);
    await sample.menu("printContact");
    expect(sample.printed).toHaveLength(2);
    expect(sample.printed[1]!.pages).toHaveLength(1);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Notes: plain/rich document, exports, URL and new-note verb", async () => {
  // The recording renderer has no HTML layout host; verify the admitted
  // document passed to it here and exercise real editing in the browser smoke.
  const receive = spyOn(RichTextEditor.prototype, "receiveHtml").mockResolvedValue("");
  const files = new Map<string, string>();
  const sample = await run(loadProject("notes.wrench"), { files });
  try {
    expect(sample.get("plain", "visible")).toBe(true);
    await sample.input("plain", "Tea <at> 4 & cake");
    const doc = sample.document()!;
    expect(doc.value).toMatchObject({ text: "Tea <at> 4 & cake", rich: false });
    expect(await sample.exportAs("txt", doc.value)).toBe("Tea <at> 4 & cake");
    expect(await sample.exportAs("html", doc.value)).toContain("Tea &lt;at&gt; 4 &amp; cake");
    await sample.fire("modeButton", "Click");
    expect(receive).toHaveBeenCalledWith("<pre>Tea &lt;at&gt; 4 &amp; cake</pre>");
    expect(doc.value).toMatchObject({ rich: true });
    expect(sample.get("plain", "visible")).toBe(false);
    expect(sample.get("page", "visible")).toBe(true);
    await sample.fire("modeButton", "Click");
    expect(doc.value).toMatchObject({ rich: false });
    await sample.deliver({ kind: "url", url: "notes:new", scheme: "notes", rest: "new" });
    const path = await sample.tell("newNote", { text: "Call Ada" });
    expect(path).toBe("/Home/Documents/Notes/Note 2.wrennote");
    expect(JSON.parse(files.get(path as string)!)).toMatchObject({ text: "Call Ada", rich: false });
    expect(sample.calls.filter((c) => c[0] === "program" && c[1] === "openFile")).toHaveLength(2);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
    receive.mockRestore();
  }
});

test("Document App template edits a text document", async () => {
  const project = documentProject();
  expect(serializeProject(parseProject(serializeProject(project)))).toBe(serializeProject(project));
  const sample = await run(project);
  try {
    await sample.input("editor", "Hello from a document");
    expect(sample.document()?.value).toBe("Hello from a document");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Tic-Tac-Toe: local play wins, resets and remains independent of a session", async () => {
  const sample = await run(loadProject("tic-tac-toe.wrench"));
  try {
    for (const n of [0, 3, 1, 4, 2]) await sample.fire(`cell${n}`, "Click");
    expect(sample.get("status", "text")).toBe("X wins");
    await sample.fire("newButton", "Click");
    expect(sample.get("status", "text")).toBe("X to play");
    expect(sample.get("cell0", "text")).toBe("");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Tasks sharing crosses form/code and leaving restores the guest's local list", async () => {
  const sessions = createTestSessionHub();
  const host = await run(loadProject("tasks-form.wrench"), { sessions });
  let peer: TestRun | null = null;
  try {
    await host.input("entry", "Milk");
    await host.fire("entry", "KeyDown", { key: "Enter" });
    await host.vm.interpret("Forms.TasksForm.model.value.host()", { library: true });
    host.vm.reset();
    await host.vm.interpret("System.print(Forms.TasksForm.model.value.sharing.value.invite)", {
      library: true,
    });
    const invite = host.vm.output().trim();
    expect(invite).toStartWith("yorelink:");
    const files = new Map([
      [
        "/Home/Documents/Tasks.json",
        JSON.stringify([
          { text: "Private task", recurring: false, who: "Grace", done: false, days: [] },
        ]),
      ],
    ]);
    peer = await run(loadProject("tasks-code.wrench"), {
      sessions,
      files,
      screenName: "Grace",
      answers: [invite],
    });
    const menu = (label: string) =>
      peer!.windows[0]!.window.getMenu()!
        .items()
        .find((m) => m.getText() === label)!;
    menu("Join Tasks…").click();
    await new Promise((r) => setTimeout(r, 50));
    const boxes = () => {
      const out: Checkbox[] = [];
      const walk = (w: WidgetNode) => {
        if (w instanceof Checkbox) out.push(w);
        w.childNodes.forEach(walk);
      };
      walk(peer!.windows[0]!.window);
      return out;
    };
    expect(boxes().map((b) => b.getText())).toEqual(["Daily habit", "Milk"]);
    await peer.click(boxes()[1]!);
    await new Promise((r) => setTimeout(r, 50));
    expect(host.get(host.rows("list")[0]!.doneBox!, "checked")).toBe(true);
    expect(host.get("status", "text")).toBe("1 of 1 done today · connected · 2 here");
    menu("Leave Sharing").click();
    await new Promise((r) => setTimeout(r, 50));
    expect(boxes().map((b) => b.getText())).toEqual(["Daily habit", "Private task"]);
    expect(JSON.parse(files.get("/Home/Documents/Tasks.json")!)[0].text).toBe("Private task");
    expect(host.vm.errors()).toEqual([]);
    expect(peer.vm.errors()).toEqual([]);
  } finally {
    peer?.vm.dispose();
    host.vm.dispose();
  }
});

test("Sketchbook: freehand and shapes stay in one document and export together", async () => {
  const sample = await run(loadProject("sketchbook.wrench"));
  try {
    await sample.fire("pad", "MouseDown", { button: "left", x: 10, y: 10 });
    await sample.fire("pad", "MouseUp", { button: "left", x: 10, y: 10 });
    await sample.fire("rectButton", "Click");
    for (const [phase, x, y] of [
      ["down", 30, 40],
      ["move", 100, 90],
      ["up", 100, 90],
    ] as const)
      expect(
        await sample.fire("canvas", "VectorPointer", { phase, x, y, button: 0, buttons: 1 }),
      ).toBe(0);
    const doc = sample.document()!;
    const value = () => doc.value as Record<string, Record<string, unknown>>;
    expect(value().s1).toMatchObject({ kind: "rect", x: 30, y: 40, w: 70, h: 50 });
    expect(value().k1!.points).toEqual([10, 10]);
    const svg = String(await sample.exportAs("svg", value()));
    expect(svg).toContain('<circle cx="10"');
    expect(svg).toContain('<rect x="30" y="40" width="70" height="50"');
    await sample.fire("pencilButton", "Click");
    const picture = await sample.paint("pad");
    expect(picture.some((c) => c.op === "drawRoundRect")).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Teapot loads its embedded OBJ through the TypeScript MeshView", async () => {
  const project = loadProject("teapot.wrench");
  const bytes = projectResource(project, "teapot.obj")!;
  const { parseObj } = await import("../../sdk/platform/renderer/obj-model.ts");
  const mesh = parseObj(new TextDecoder().decode(bytes));
  expect(mesh.positions.length / 3).toBe(5408);
  expect(mesh.indices.length / 3).toBe(9216);
  expect(project.modules).toEqual([]);
  const vm = await run(project);
  try {
    expect(vm.vm.errors()).toEqual([]);
  } finally {
    vm.vm.dispose();
  }
}, 30000);

test("Solitaire's stock, undo and four variants run through the Wren card table", async () => {
  const sample = await run(loadProject("solitaire.wrench"), sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const faceCount = async () =>
      (await sample.paint("board")).filter((c) => c.op === "drawPath").length;
    const before = await faceCount();
    for (const event of ["MouseDown", "MouseUp"])
      await sample.fire("board", event, { button: "left", x: 35, y: 54 });
    expect(await faceCount()).toBeGreaterThan(before);
    await sample.fire("undoButton", "Click");
    expect(await faceCount()).toBe(before);
    for (const [button, minimum] of [
      ["freecellButton", 52],
      ["spiderButton", 10],
      ["pyramidButton", 28],
      ["klondikeButton", 7],
    ] as const) {
      await sample.fire(button, "Click");
      expect(
        (await sample.paint("board")).filter((c) => c.op === "drawText").length,
      ).toBeGreaterThanOrEqual(minimum);
    }
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Klondike draw option changes stock draws and keeps the deal intact", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0]!;
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          code: form.doc.code.replace(
            "top(id as Any) {",
            `stockCounts() { "%(_table.cardsIn("stock").count),%(_table.cardsIn("waste").count)" }
        top(id as Any) {`,
          ),
        },
      },
    ],
  };
  const sample = await run(project, sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const counts = async () => {
      const before = sample.vm.output().length;
      await sample.vm.interpret("System.print(Forms.Solitaire.stockCounts())", { library: true });
      return sample.vm.output().slice(before).trim();
    };
    const clickStock = async () => {
      for (const event of ["MouseDown", "MouseUp"] as const)
        await sample.fire("board", event, { button: "left", x: 35, y: 54 });
    };
    if (sample.get("drawButton", "text") === "Draw 1") await sample.fire("drawButton", "Click");
    expect(sample.get("drawButton", "text")).toBe("Draw 3");
    expect(await counts()).toBe("24,0");
    await clickStock();
    expect(await counts()).toBe("21,3");
    await sample.fire("undoButton", "Click");
    expect(await counts()).toBe("24,0");
    await sample.fire("drawButton", "Click");
    expect(sample.get("drawButton", "text")).toBe("Draw 1");
    expect(await counts()).toBe("24,0");
    await clickStock();
    expect(await counts()).toBe("23,1");
    await sample.fire("freecellButton", "Click");
    expect(sample.get("drawButton", "visible")).toBe(false);
    await sample.fire("klondikeButton", "Click");
    expect(sample.get("drawButton", "visible")).toBe(true);
    expect(sample.get("drawButton", "text")).toBe("Draw 1");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Solitaire highlights playable hints in all four variants", async () => {
  const sample = await run(loadProject("solitaire.wrench"), sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const hint = async () => {
      await sample.fire("hintButton", "Click");
      return (await sample.paint("board")).filter(
        (c) =>
          c.op === "drawRoundRect" &&
          [Color.hex("#f4d35e").toString(), Color.hex("#62d9b5").toString()].includes(
            c.paint.color,
          ),
      );
    };
    expect((await hint()).length).toBeGreaterThan(0);
    for (const button of ["freecellButton", "spiderButton", "pyramidButton"] as const) {
      await sample.fire(button, "Click");
      expect((await hint()).length).toBeGreaterThan(0);
    }
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Solitaire hints do not cycle cards between equivalent piles", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0]!;
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          code: form.doc.code.replace(
            "top(id as Any) {",
            `auditHintCycle() {
          _mode = "klondike"
          build()
          var six = PlayingCards.card("♠", 6, 0, true)
          _table.place("T0", [PlayingCards.card("♥", 7, 0, true), six])
          _table.place("T1", [PlayingCards.card("♦", 7, 1, true)])
          _table.place("T2", [PlayingCards.card("♥", 7, 2, true)])
          hintClick(null)
          var first = hint()
          if (first["cards"].count != 1 || first["cards"][0] != six["id"] || first["piles"][0] != "T1") return false
          _table.moveCards([six["id"]], "T1")
          hintClick(null)
          var second = hint()
          if (second["cards"].count != 1 || second["cards"][0] != six["id"] || second["piles"][0] != "T2") return false
          _table.moveCards([six["id"]], "T2")
          hintClick(null)
          if (!hint()["cards"].isEmpty || !hint()["piles"].isEmpty) return false
          build()
          _table.place("F0", [PlayingCards.card("♠", 1, 0, true), PlayingCards.card("♠", 2, 0, true)])
          _table.place("T0", [PlayingCards.card("♥", 3, 1, true)])
          hintClick(null)
          return hint()["cards"].isEmpty && hint()["piles"].isEmpty
        }
        top(id as Any) {`,
          ),
        },
      },
    ],
  };
  const sample = await run(project, sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const before = sample.vm.output().length;
    await sample.vm.interpret("System.print(Forms.Solitaire.auditHintCycle())", { library: true });
    expect(sample.vm.output().slice(before).trim()).toBe("true");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("a delayed first canvas frame still starts the Solitaire deal animation", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0]!;
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          code: form.doc.code.replace(
            "top(id as Any) {",
            `firstDealMotion() { _table.dealMotionState(top("T0")["id"]) }
        top(id as Any) {`,
          ),
        },
      },
    ],
  };
  const library = readFileSync(new URL("card-table-library.wrench", DIR), "utf8").replace(
    "dealAnimate(origin as Any, ids as Any, stagger as Any) {",
    `dealMotionState(id as Any) {
          var motion = _motions[id]
          if (motion == null) return "gone"
          return motion["at"] == null ? "pending" : "running"
        }
        dealAnimate(origin as Any, ids as Any, stagger as Any) {`,
  );
  const sample = await run(project, {
    libraries: new Map([[CARD_TABLE_LIBRARY, library]]),
  });
  try {
    await sample.fire("Form", "Load");
    const motion = async () => {
      const before = sample.vm.output().length;
      await sample.vm.interpret("System.print(Forms.Solitaire.firstDealMotion())", {
        library: true,
      });
      return sample.vm.output().slice(before).trim();
    };
    expect(await motion()).toBe("pending");
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await motion()).toBe("pending");
    expect((await sample.frame("board", 0.016)).length).toBeGreaterThan(0);
    expect(await motion()).toBe("running");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("generated Klondike deals can win with draw one and draw three", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0]!;
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          code: form.doc.code.replace(
            "top(id as Any) {",
            `auditDeals() {
          for (run in 0...16) {
            if (run > 0) {
              build()
              deal()
            }
            _drawCount = run < 8 ? 3 : 1
            if (_dealSolution.count != 52) return false
            for (id in _dealSolution) {
              var from = null
              for (col in 0...7) if (top("T%(col)") != null && top("T%(col)")["id"] == id) from = "T%(col)"
              if (from == null && top("waste") != null && top("waste")["id"] == id) from = "waste"
              if (from == null) {
                for (draw in 0...3) {
                  if (top("waste") != null && top("waste")["id"] == id) break
                  if (_table.cardsIn("stock").isEmpty) return false
                  stockClick()
                }
                if (top("waste") == null || top("waste")["id"] != id) return false
                from = "waste"
              }
              var card = top(from)
              var foundationPile = null
              for (s in 0...4) if (PlayingCards.suits[s] == card["suit"]) foundationPile = "F%(s)"
              if (!foundation(card, foundationPile)) return false
              _table.moveCards([id], foundationPile)
              if (from.startsWith("T") && top(from) != null) _table.flip(top(from)["id"], true)
            }
            if (!isWon() || !_table.cardsIn("stock").isEmpty || !_table.cardsIn("waste").isEmpty) return false
          }
          return true
        }
        top(id as Any) {`,
          ),
        },
      },
    ],
  };
  const sample = await run(project, sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const before = sample.vm.output().length;
    await sample.vm.interpret("System.print(Forms.Solitaire.auditDeals())", { library: true });
    expect(sample.vm.output().slice(before).trim()).toBe("true");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
}, 15000);

test("Solitaire reports proven dead ends without hiding possible moves", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0]!;
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          code: form.doc.code.replace(
            "top(id as Any) {",
            `auditDeadEnds() {
          _mode = "klondike"
          build()
          _table.place("T0", [PlayingCards.card("♠", 7, 0, true)])
          _table.place("T1", [PlayingCards.card("♠", 9, 1, true)])
          _table.place("stock", [PlayingCards.card("♠", 2, 2, false)])
          checkUnwinnable()
          if (!_lost) return false
          build()
          _table.place("T0", [PlayingCards.card("♠", 7, 0, true)])
          _table.place("stock", [PlayingCards.card("♥", 1, 1, false)])
          checkUnwinnable()
          if (_lost) return false
          _mode = "freecell"
          build()
          for (i in 0...8) _table.place("T%(i)", [PlayingCards.card("♠", 7, i, true)])
          for (i in 0...4) _table.place("C%(i)", [PlayingCards.card("♠", 7, 8 + i, true)])
          checkUnwinnable()
          if (!_lost) return false
          _mode = "spider"
          build()
          for (i in 0...10) _table.place("T%(i)", [PlayingCards.card("♠", 7, i, true)])
          checkUnwinnable()
          if (!_lost) return false
          _mode = "pyramid"
          build()
          _table.place("P0-0", [PlayingCards.card("♠", 1, 0, true)])
          _table.place("stock", [PlayingCards.card("♠", 2, 1, false)])
          checkUnwinnable()
          return _lost
        }
        top(id as Any) {`,
          ),
        },
      },
    ],
  };
  const sample = await run(project, sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const before = sample.vm.output().length;
    await sample.vm.interpret("System.print(Forms.Solitaire.auditDeadEnds())", { library: true });
    expect(sample.vm.output().slice(before).trim()).toBe("true");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Card Table paints dragged cards last and releases from the pointer position", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0]!;
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          form: { ...form.doc.form, handlers: { Load: "formLoad" } },
          controls: form.doc.controls.filter((c) => c.name === "board"),
          code: `import "gui/form" for Form
import "gui/pictures" for CanvasPaintEvent
import "/Home/Library/Wrench/Libraries/Card Table.wrench" for CardTable
class Solitaire is Form {
  _table as Any
  formLoad(e as Any) {
    _table = CardTable.new(board, 780, 636)
    _table.setPiles([
      {"id": "a", "type": "tableau", "x": 10, "y": 20},
      {"id": "b", "type": "tableau", "x": 100, "y": 20},
      {"id": "c", "type": "tableau", "x": 200, "y": 20},
      {"id": "waste", "type": "waste", "x": 90, "y": 120, "fanX": 14, "fanVisible": 3}
    ])
    _table.place("a", [{"id": "drag", "suit": "♠", "rank": 1, "faceUp": true}])
    _table.place("b", [{"id": "still", "suit": "♥", "rank": 2, "faceUp": true}])
    var waste = []
    for (i in 0...10) waste.add({"id": "w%(i)", "suit": "♦", "rank": i % 13 + 1, "faceUp": true})
    _table.place("waste", waste)
    _table.onDragRequest {|tap as Any| _table.dragCards(["drag"]) }
    _table.onMove {|move as Any| _table.moveCards(move["cards"], move["to"]) }
  }
  boardPaint(e as CanvasPaintEvent) { _table.paint(e.painter) }
  boardUpdate(e as Any) { _table.update(e.elapsed) }
  boardMouseDown(e as Any) { _table.pointer("down", e.x, e.y, e.button) }
  boardMouseMove(e as Any) { _table.pointer("move", e.x, e.y, e.button) }
  boardMouseUp(e as Any) { _table.pointer("up", e.x, e.y, e.button) }
}`,
        },
      },
    ],
  };
  const sample = await run(project, sampleOptions("solitaire.wrench"));
  try {
    await sample.fire("Form", "Load");
    const faces = async () =>
      (await sample.paint("board"))
        .filter(
          (c) => c.op === "drawRoundRect" && c.paint.color === Color.hex("#fdfdfb").toString(),
        )
        .filter((c) => c.y === 20)
        .map((c) => c.x);
    const wasteFaces = (await sample.paint("board"))
      .filter(
        (c) =>
          c.op === "drawRoundRect" &&
          c.paint.color === Color.hex("#fdfdfb").toString() &&
          c.y === 120,
      )
      .map((c) => c.x);
    expect(wasteFaces).toEqual([90, 90, 90, 90, 90, 90, 90, 90, 104, 118]);
    await sample.fire("board", "MouseDown", { button: "left", x: 20, y: 30 });
    await sample.fire("board", "MouseMove", { button: "left", x: 140, y: 30 });
    expect(await faces()).toEqual([100, 130]);
    await sample.fire("board", "MouseUp", { button: "left", x: 230, y: 30 });
    const afterRelease = await faces();
    expect(afterRelease[0]).toBe(100);
    expect(afterRelease[1]).toBeGreaterThan(200);
    expect(afterRelease[1]).toBeLessThanOrEqual(220);
    await sample.frame("board", 0.3);
    await sample.fire("board", "MouseDown", { button: "left", x: 210, y: 30 });
    await sample.fire("board", "MouseMove", { button: "left", x: 310, y: 30 });
    await sample.fire("board", "MouseUp", { button: "left", x: 310, y: 30 });
    const snapback = await faces();
    expect(snapback[1]).toBeGreaterThan(280);
    expect(snapback[1]).toBeLessThanOrEqual(300);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});

test("Hearts selects three distinct cards, passes them, and starts the AI turn", async () => {
  const sample = await run(loadProject("hearts.wrench"), sampleOptions("hearts.wrench"));
  try {
    await sample.fire("Form", "Load");
    expect(sample.get("passButton", "enabled")).toBe(false);
    for (const x of [80, 102, 124]) {
      await sample.fire("board", "MouseDown", { button: "left", x, y: 400 });
      await sample.fire("board", "MouseUp", { button: "left", x, y: 400 });
    }
    expect(sample.get("passButton", "enabled")).toBe(true);
    await sample.fire("passButton", "Click");
    expect(sample.get("passButton", "visible")).toBe(false);
    expect(sample.timers().some((t) => t.ms === 450)).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    sample.vm.dispose();
  }
});
