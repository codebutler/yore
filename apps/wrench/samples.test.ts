// Every sample under samples/ is a committed project AND an acceptance
// fixture: it must parse, its generated prelude and form text must compile on
// the real Wren VM, and its handlers must do what the sample promises. The
// host here is an in-memory stand-in for runtime.ts's bridge (same prelude,
// same coercion), so what is asserted is the Wren the user would run.

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { Color } from "../../sdk/std/color.ts";
import {
  parseProject,
  projectResource,
  serializeProject,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { startTestRun, type TestRunOptions } from "../../sdk/wren/runtime/test-run.ts";
import { setTrayField, type FormDoc } from "../../sdk/wren/runtime/form-model.ts";
import { formArg, storeHistorySource } from "../../sdk/wren/runtime/prelude.ts";
import { Button, Checkbox, Input, Text } from "../../sdk/gui/toolkit.ts";
import { menuRows, type Menu } from "../../sdk/gui/internal/menu-tree.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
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

const DIR = new URL("./samples/", import.meta.url);

// Signature tells Wrench what to do (`import "apps" for Wrench`): the
// program's "apps" module is made from the roster, which boot fills.
if (!APPS.wrench)
  bindAppRuntime(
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
  );

function loadProject(file: string): ProjectDoc {
  return parseProject(readFileSync(new URL(file, DIR), "utf8"));
}

/** A one-form sample's form. */
function load(file: string): FormDoc {
  return loadProject(file).forms[0]!.doc;
}

/** Boot a sample the way runtime.ts does, over an in-memory host. */
function run(doc: FormDoc | ProjectDoc, opts: TestRunOptions = {}) {
  const project: ProjectDoc =
    "forms" in doc ? doc : { ...parseProject(""), forms: [{ id: "f_1", doc }] };
  return startTestRun(project, opts);
}

// Where Phone Book imports the Contacts library from (sample-catalog.ts
// installs it there when Phone Book is opened).
const CONTACTS_LIBRARY = "/Home/Library/Wrench/Libraries/Contacts.wrench";

// Where Dinner Review imports the Review Controls pack from (opening it
// installs the pack there, in the Controls folder).
const REVIEW_CONTROLS = "/Home/Library/Wrench/Controls/Review Controls.wrench";

/** What a sample needs to run: Phone Book, its library; Dinner Review, its
 *  pack. */
function sampleOptions(file: string): TestRunOptions {
  if (file === "dinner-review.wrench")
    return {
      file: "/Home/Documents/Dinner Review.wrench",
      libraries: new Map([
        [REVIEW_CONTROLS, readFileSync(new URL("review-controls.wrench", DIR), "utf8")],
      ]),
    };
  if (file !== "phone-book.wrench") return {};
  return {
    file: "/Home/Documents/Phone Book.wrench",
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
    "beat-box.wrench",
    "bill-splitter.wrench",
    "booking.wrench",
    "bouncer.wrench",
    "bouncing-shapes.wrench",
    "buzz-lounge.wrench",
    "card-file.wrench",
    "chat-room.wrench",
    "contacts-library.wrench",
    "countdown.wrench",
    "desk-setup.wrench",
    "dinner-review.wrench",
    "drag-and-drop.wrench",
    "flashcards.wrench",
    "front-porch.wrench",
    "glyph-finder.wrench",
    "habits.wrench",
    "hashtag-wall.wrench",
    "hello.wrench",
    "jotter.wrench",
    "ledger.wrench",
    "life.wrench",
    "memo.wrench",
    "minesweeper.wrench",
    "note-to-self.wrench",
    "oscilloscope.wrench",
    "phone-book.wrench",
    "poster.wrench",
    "print-demo.wrench",
    "reaction-test.wrench",
    "resizable-notes.wrench",
    "review-controls.wrench",
    "rolodex.wrench",
    "serpent.wrench",
    "shelf.wrench",
    "shopping-list.wrench",
    "signature.wrench",
    "sketch-pad.wrench",
    "sketchbook.wrench",
    "star-rating.wrench",
    "sticky-notes.wrench",
    "stopwatch.wrench",
    "teapot.wrench",
    "tic-tac-toe.wrench",
    "todo-code.wrench",
    "todo-form.wrench",
    "two-player-tic-tac-toe.wrench",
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
});

test("every sample is in canonical form: parse → write gives the same bytes", () => {
  // Samples hold only non-default values, in the writer's key order, so a
  // save in Wrench leaves an untouched sample byte-identical.
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".wrench"))) {
    const text = readFileSync(new URL(file, DIR), "utf8");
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
    const ada = await run(loadProject("two-player-tic-tac-toe.wrench"), {
      sessions,
      screenName: "Ada",
    });
    expect(ada.get("status", "text")).toBe("Host a game or join one");
    await ada.fire("hostButton", "Click");
    await settle();
    const invite = String(ada.get("invite", "value"));
    expect(invite.startsWith("yorelink:join?")).toBe(true);
    expect(ada.get("status", "text")).toBe("Waiting for a second player");
    // Nobody to play with yet: the cell stays empty.
    await ada.fire("cell4", "Click");
    expect(ada.get("cell4", "text")).toBe("");

    const grace = await run(loadProject("two-player-tic-tac-toe.wrench"), {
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

describe("Buzz Lounge", () => {
  test("two users in one Buzz room: lines, /me, members and history", async () => {
    const chat = createTestChatHub();
    const ada = await run(loadProject("buzz-lounge.wrench"), { chat, screenName: "Ada" });
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(ada.get("status", "text")).toBe("Nobody else here yet.");
    ada.type("message", "value", "hello, lounge");
    await ada.fire("sendButton", "Click");
    await settle();
    expect(ada.get("log", "options")).toBe("Ada: hello, lounge");

    const grace = await run(loadProject("buzz-lounge.wrench"), { chat, screenName: "Grace" });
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
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    await settle();
    expect(ada.get("status", "text")).toBe("Nobody else is here yet.");
    const grace = await run(loadProject("chat-room.wrench"), {
      network: { hub, peer: "peer-grace" },
      screenName: "Grace",
    });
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

describe("Rolodex", () => {
  test("a Store in the tray: Add selects a new contact, linked detail boxes edit its cells, rules show as problems, History undoes, persist saves and reloads", async () => {
    const files = new Map<string, string>();
    const sample = await run(loadProject("rolodex.wrench"), { files });
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.rows("list")).toEqual([]);
      expect(sample.get("status", "text")).toBe("0 contacts");
      expect(sample.get("deleteButton", "enabled")).toBe(false);
      // Nothing selected: the chain through null shows the row's default.
      expect(sample.get("nameBox", "enabled")).toBe(false);
      expect(sample.get("nameBox", "value")).toBe("");
      await sample.fire("addButton", "Click");
      expect(sample.vm.errors()).toEqual([]);
      let rows = sample.rows("list");
      expect(rows.length).toBe(1);
      expect(sample.get(rows[0]!.nameLabel!, "text")).toBe("(no name)");
      expect(sample.get("status", "text")).toBe("1 contact");
      expect(sample.get("nameBox", "enabled")).toBe(true);
      expect(sample.get("deleteButton", "enabled")).toBe(true);
      expect(sample.get("problems", "visible")).toBe(true);
      expect(sample.get("problems", "text")).toBe("A contact needs a name.");
      // The detail box is linked to the selected contact's cell: typing
      // writes the record, and the row and the rules follow.
      await sample.input("nameBox", "Ada");
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.get(rows[0]!.nameLabel!, "text")).toBe("Ada");
      expect(sample.get("problems", "visible")).toBe(false);
      await sample.input("emailBox", "ada");
      expect(sample.get("problems", "text")).toBe("An email needs an @.");
      await sample.input("emailBox", "ada@lovelace.net");
      expect(sample.get("problems", "visible")).toBe(false);
      // Every change is a history step (a field's edits coalesce), posted
      // to the window's History panel.
      const timeline = () =>
        sample.storeHistory("f_1", "t_rolodex") as {
          steps: { label: string }[];
          position: number;
          reset: { label: string } | null;
        };
      expect(timeline().steps.map((s) => s.label)).toEqual([
        "Add",
        "name → Ada",
        "email → ada@lovelace.net",
      ]);
      // Undo through the mirror's path: the cell goes back, and so does the box.
      await sample.vm.interpret(storeHistorySource("f_1", "t_rolodex", "undo"), { library: true });
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.get("emailBox", "value")).toBe("");
      expect(timeline().position).toBe(2);
      // persist: the save lands 400 ms after the last change.
      const save = sample.timers().find((t) => t.kind === "after");
      expect(save).toBeDefined();
      await sample.tick(save!.id);
      // Each record is saved with the stable id it carries on the wire.
      expect(JSON.parse(files.get("/Home/Documents/Rolodex.json")!)).toEqual([
        { name: "Ada", phone: "", email: "", id: expect.stringMatching(/^[a-z0-9]{8,}$/) },
      ]);
      // A second contact, then Delete removes the selected one.
      await sample.fire("addButton", "Click");
      expect(sample.rows("list").length).toBe(2);
      await sample.fire("deleteButton", "Click");
      rows = sample.rows("list");
      expect(rows.length).toBe(1);
      expect(sample.get(rows[0]!.nameLabel!, "text")).toBe("Ada");
      expect(sample.get("nameBox", "enabled")).toBe(false);
      // Another program writes the file: the Store reloads and its history
      // starts over, saying so.
      await sample.writeFile(
        "/Home/Documents/Rolodex.json",
        JSON.stringify([
          { name: "Grace", phone: "", email: "grace@navy.mil" },
          { name: "Ada", phone: "", email: "" },
        ]),
      );
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.rows("list").map((r) => sample.get(r.nameLabel!, "text"))).toEqual([
        "Grace",
        "Ada",
      ]);
      expect(timeline().steps).toEqual([]);
      expect(timeline().reset?.label).toBe("Reloaded from Rolodex.json");
      expect(sample.get("status", "text")).toBe("2 contacts");
    } finally {
      sample.vm.dispose();
    }
    // A fresh run reads the file back.
    const again = await run(loadProject("rolodex.wrench"), { files });
    try {
      expect(again.vm.errors()).toEqual([]);
      expect(again.rows("list").map((r) => again.get(r.nameLabel!, "text"))).toEqual([
        "Grace",
        "Ada",
      ]);
    } finally {
      again.vm.dispose();
    }
  });
});

describe("Habits", () => {
  test("a Store, a Timer and queries: a row's one-way Checked follows the habit's days, its Change handler writes them, a streak names the module", async () => {
    const sample = await run(loadProject("habits.wrench"));
    try {
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.get("status", "text")).toBe("0 of 0 done today");
      const tick = sample.timers().find((t) => t.kind === "timer");
      expect(tick).toMatchObject({ ms: 60000, enabled: true });
      sample.type("entry", "value", "Run");
      await sample.fire("entry", "KeyDown", { key: "Enter" });
      sample.type("entry", "value", "Read");
      await sample.fire("entry", "KeyDown", { key: "Enter" });
      expect(sample.vm.errors()).toEqual([]);
      const rows = sample.rows("list");
      expect(rows.map((r) => sample.get(r.doneBox!, "text"))).toEqual(["Run", "Read"]);
      expect(sample.get(rows[0]!.doneBox!, "checked")).toBe(false);
      expect(sample.get(rows[0]!.streak!, "text")).toBe("0 day streak");
      // Ticking the box adds today to the habit's days: the one-way formula
      // over the days and the query in the status follow.
      await sample.click(rows[0]!.doneBox!);
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.get(rows[0]!.doneBox!, "checked")).toBe(true);
      expect(sample.get(rows[0]!.streak!, "text")).toBe("1 day streak");
      expect(sample.get("status", "text")).toBe("1 of 2 done today");
      await sample.click(rows[0]!.doneBox!);
      expect(sample.get(rows[0]!.doneBox!, "checked")).toBe(false);
      expect(sample.get("status", "text")).toBe("0 of 2 done today");
      // The Timer re-reads today: nothing moves within the minute.
      await sample.tick(tick!.id);
      expect(sample.vm.errors()).toEqual([]);
      expect(sample.get("status", "text")).toBe("0 of 2 done today");
    } finally {
      sample.vm.dispose();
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

describe("Address Book", () => {
  const FILE = "/Home/Documents/Address Book.json";

  test("two forms and a module; Add shows the card as a dialog; contacts persist across runs", async () => {
    const project = loadProject("address-book.wrench");
    expect(project.forms.map((f) => f.doc.form.name)).toEqual(["Book", "Card"]);
    expect(project.modules.map((m) => m.name)).toEqual(["Contacts"]);
    const files = new Map<string, string>();
    const first = await run(project, { files });
    expect(first.shown()).toEqual(["Book"]);
    expect(first.get("status", "text")).toBe("0 contacts");
    // Add: the card is a dialog (showDialog); the user types and presses OK,
    // and close(contact) hands the contact back.
    const add = (name: string, phone: string) => {
      first.modalDo(() => {
        first.type("nameText", "value", name);
        first.type("phoneText", "value", phone);
      });
      first.modal("okButton", "Click");
      return first.fire("addButton", "Click");
    };
    expect(await add("Grace Hopper", "555-0100")).toBe(0);
    expect(await add("Ada Lovelace", "555-0199")).toBe(0);
    expect(first.shown()).toEqual(["Book"]);
    // Sorted by the module; saved to Documents.
    expect(first.get("names", "options")).toBe("Ada Lovelace\nGrace Hopper");
    expect(first.get("status", "text")).toBe("2 contacts");
    expect(JSON.parse(files.get(FILE)!)).toEqual([
      { name: "Ada Lovelace", phone: "555-0199", email: "" },
      { name: "Grace Hopper", phone: "555-0100", email: "" },
    ]);
    // A card with no name is refused, then cancelled: nothing changes.
    first.modal("okButton", "Click");
    first.modal("cancelButton", "Click");
    await first.fire("addButton", "Click");
    expect(first.messages).toContain("A contact needs a name.");
    expect(first.loaded()).toEqual(["Book"]);
    expect(first.get("status", "text")).toBe("2 contacts");
    expect(first.vm.errors()).toEqual([]);
    first.vm.dispose();

    // A new run reads the file back; Edit and Delete work on the selection.
    const second = await run(project, { files, answers: ["Delete"] });
    expect(second.get("names", "options")).toBe("Ada Lovelace\nGrace Hopper");
    second.type("names", "selectedIndex", 1);
    second.modalDo(() => second.type("emailText", "value", "grace@navy.mil"));
    second.modal("okButton", "Click");
    await second.fire("editButton", "Click");
    expect(JSON.parse(files.get(FILE)!)[1]).toEqual({
      name: "Grace Hopper",
      phone: "555-0100",
      email: "grace@navy.mil",
    });
    second.type("names", "selectedIndex", 0);
    await second.fire("deleteButton", "Click");
    expect(second.messages).toContain("Delete Ada Lovelace?");
    expect(second.get("names", "options")).toBe("Grace Hopper");
    expect(JSON.parse(files.get(FILE)!).map((c: { name: string }) => c.name)).toEqual([
      "Grace Hopper",
    ]);
    expect(second.vm.errors()).toEqual([]);
    second.vm.dispose();
  });
});

describe("Card File", () => {
  test("controls in the split's panes and the bars: New, edit, Delete", async () => {
    const project = loadProject("card-file.wrench");
    const controls = project.forms[0]!.doc.controls;
    expect(controls.filter((c) => c.parent === "c_split").map((c) => [c.name, c.slot])).toEqual([
      ["titles", "a"],
      ["titleText", "b"],
      ["bodyText", "b"],
    ]);
    const sample = await run(project);
    expect(sample.get("status", "text")).toBe("1 card");
    expect(sample.get("titleText", "value")).toBe("Welcome");
    await sample.fire("newButton", "Click");
    expect(sample.get("status", "text")).toBe("2 cards");
    sample.type("titleText", "value", "Groceries");
    await sample.fire("titleText", "Input");
    expect(sample.get("titles", "options")).toBe("Welcome\nGroceries");
    await sample.fire("deleteButton", "Click");
    expect(sample.get("titles", "options")).toBe("Welcome");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Print Demo", () => {
  test("Print Form prints the form; Print List sends a two-page Printer document", async () => {
    const sample = await run(load("print-demo.wrench"));
    await sample.fire("printFormButton", "Click");
    expect(sample.printedForms().map(([form]) => form)).toEqual(["f_1"]);
    expect(sample.get("status", "text")).toBe("Sent the form to the printer.");

    sample.type("notesText", "value", "Milk\n  Eggs \n\nTea");
    await sample.fire("printListButton", "Click");
    expect(sample.printed).toHaveLength(1);
    const [doc] = sample.printed;
    expect(doc!.pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Shopping List", "3 items", "", "1. Milk", "2. Eggs", "3. Tea"],
      ["Page 2: the list as typed", "Milk", "  Eggs ", "", "Tea"],
    ]);
    expect(doc!.pages[0]![0]!.font).toMatchObject({ size: 28, bold: true });
    expect(doc!.pages[1]![0]!.font).toMatchObject({ name: "code", italic: true });
    expect(sample.get("status", "text")).toBe("Printed 3 items on 2 pages.");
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

describe("Tic-Tac-Toe", () => {
  test("the board is a container of line Shapes and Labels; three in a row wins", async () => {
    const project = loadProject("tic-tac-toe.wrench");
    const board = project.forms[0]!.doc.controls.filter((c) => c.parent === "c_board");
    expect(board.map((c) => c.type).sort()).toEqual([
      ...Array(4).fill("Shape"),
      ...Array(9).fill("Text"),
    ]);
    const sample = await run(project);
    expect(sample.get("status", "text")).toBe("X to move");
    for (const cell of [0, 3, 1, 4, 2]) expect(await sample.fire(`cell${cell}`, "Click")).toBe(0);
    expect(sample.get("cell0", "text")).toBe("X");
    expect(sample.get("cell3", "text")).toBe("O");
    expect(sample.get("status", "text")).toBe("X wins!");
    expect(sample.get("banner", "strokeColor")).toBe("#ff0000");
    // Clicking after the game is over does nothing; New Game clears it.
    await sample.fire("cell8", "Click");
    expect(sample.get("cell8", "text")).toBe("");
    await sample.fire("newButton", "Click");
    expect(sample.get("cell0", "text")).toBe("");
    expect(sample.get("banner", "borderColor")).toBeNull();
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
  });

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
  });
});

describe("Bouncer (a made game, G5)", () => {
  test("its app is a game; in the IDE it loads like any form", async () => {
    const project = loadProject("bouncer.wrench");
    expect(project.project.app.kind).toBe("game");
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("field", "animate")).toBe(true);
    sample.vm.dispose();
  });
  test("each frame moves the square and draws it", async () => {
    const sample = await run(loadProject("bouncer.wrench"));
    const square = (drawn: readonly { op: string }[]) => drawn.find((c) => c.op === "drawRect");
    expect(square(await sample.frame("field", 0))).toMatchObject({ x: 40, y: 40, width: 48 });
    // 220 and 160 pixels a second, for a tenth of a second.
    expect(square(await sample.frame("field", 0.1))).toMatchObject({ x: 62, y: 56 });
    const drawn = await sample.paint("field", { width: 400, height: 300 });
    expect(drawn.at(-1)).toMatchObject({ op: "drawText", text: "Escape ends the game", y: 286 });
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Serpent (a made game that takes the keyboard, G5)", () => {
  test("a game; its form hears the keys, and Space pauses", async () => {
    const project = loadProject("serpent.wrench");
    expect(project.project.app.kind).toBe("game");
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    expect(await sample.fire("Form", "KeyDown", { key: "ArrowUp" })).toBe(0);
    expect(await sample.fire("Form", "KeyDown", { key: " " })).toBe(0);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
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

describe("Booking (a UserControl with a slot, F15.6)", () => {
  test("the controls placed in a Card's body are the form's, drawn inside the card", async () => {
    const project = loadProject("booking.wrench");
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    // The cards' titles reached their frames before Load.
    expect(sample.controlOf("u_card~c_who", "box", "title")).toBe("Who");
    expect(sample.controlOf("u_card~c_when", "box", "title")).toBe("Seats");
    expect(sample.get("summary", "text")).toBe("Someone: 2 seats");
    // nameText lives in whoCard's slot, yet is the form's control.
    sample.type("nameText", "value", "Ada");
    expect(await sample.fire("nameText", "Input")).toBe(0);
    expect(sample.get("summary", "text")).toBe("Ada: 2 seats");
    sample.type("seats", "value", 3);
    expect(await sample.fire("seats", "Input")).toBe(0);
    expect(sample.get("seatsLabel", "text")).toBe("3 seats");
    expect(sample.get("summary", "text")).toBe("Ada: 3 seats");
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
    // Stored values reached each one before Load: service's value, noise's
    // forwarded caption and its value through its own setter.
    expect(sample.controlOf(part("u_rating", "c_service"), "score")).toBe("3 / 5");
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

describe("Resizable Notes", () => {
  test("a Row and a Column hold their controls; anchors; Form_Resize; the buttons edit", async () => {
    const project = loadProject("resizable-notes.wrench");
    const controls = project.forms[0]!.doc.controls;
    const inside = (id: string) => controls.filter((c) => c.parent === id).map((c) => c.name);
    expect(inside("c_tools")).toEqual(["newButton", "upperButton", "lowerButton", "count"]);
    expect(inside("c_side")).toEqual(["historyLabel", "history", "clearButton"]);
    // The notes Fill the form on both axes (they follow all four edges).
    expect(controls.find((c) => c.name === "body")!.props).toMatchObject({
      widthSizing: "fill",
      heightSizing: "fill",
    });
    const sample = await run(project);
    expect(await sample.fire("Form", "Resize")).toBe(0);
    expect(sample.get("sizeLabel", "text")).toBe("480 x 320");
    sample.type("body", "value", "one two  three");
    await sample.fire("body", "Input");
    expect(sample.get("count", "text")).toBe("3 words");
    // Code setting Body.text raises no Change; the buttons count words themselves.
    await sample.fire("upperButton", "Click");
    expect(sample.get("body", "value")).toBe("ONE TWO  THREE");
    await sample.fire("lowerButton", "Click");
    expect(sample.get("body", "value")).toBe("one two  three");
    expect(sample.get("history", "options")).toBe("UPPER\nlower");
    await sample.fire("newButton", "Click");
    expect(sample.get("count", "text")).toBe("0 words");
    await sample.fire("clearButton", "Click");
    expect(sample.get("history", "options")).toBe("");
    sample.vm.dispose();
  });

  test("menus: File (shortcuts, Recent made in code), a checked View item, a popup Edit", async () => {
    const files = new Map([["/Home/Documents/Todo.txt", "buy milk"]]);
    const project = loadProject("resizable-notes.wrench");
    const sample = await run(project, { files, answers: ["/Home/Documents/Todo.txt"] });
    const rows = () => sample.menuRows();
    const sub = (label: string) => menuRows(rows().find((r) => r.label === label)!.items as Menu);
    // Edit is hidden: only File and View are in the title's menu.
    expect(rows().map((r) => r.label)).toEqual(["File", "View"]);
    expect(sub("File").map((r) => (r.separator ? "-" : r.label))).toEqual([
      "New",
      "Open…",
      "Save",
      "-",
      "Recent",
      "-",
      "Exit",
    ]);
    expect(sub("File")[1]!.shortcut).toBe("Ctrl+O");
    expect(sub("File")[4]!.disabled).toBe(true);
    // Open reads the file and adds it to Recent (an item made in code).
    expect(await sample.menu("fileOpen")).toBe(0);
    expect(sample.get("body", "value")).toBe("buy milk");
    const recent = sub("File").find((r) => r.label === "Recent")!;
    expect(menuRows(recent.items as Menu).map((r) => r.label)).toEqual([
      "/Home/Documents/Todo.txt",
    ]);
    // Save writes it back.
    sample.type("body", "value", "buy milk and eggs");
    expect(await sample.menu("fileSave")).toBe(0);
    expect(files.get("/Home/Documents/Todo.txt")).toBe("buy milk and eggs");
    // The checked View item hides the word count.
    expect(sub("View")[0]).toMatchObject({ label: "Word Count", current: true });
    expect(await sample.menu("viewWordCount")).toBe(0);
    expect(sample.get("count", "visible")).toBe(false);
    expect(sub("View")[0]!.current).toBeUndefined();
    // Right-click pops up the hidden Edit menu; its two case items share one handler.
    expect(await sample.fire("Form", "MouseUp", { button: "right", x: 10, y: 10 })).toBe(0);
    expect(
      sample.popups
        .at(-1)![1]
        .items()
        .map((m) => m.getText()),
    ).toEqual(["UPPERCASE", "lowercase", "", "Clear History"]);
    expect(await sample.menu("editUpper")).toBe(0);
    expect(sample.get("body", "value")).toBe("BUY MILK AND EGGS");
    expect(await sample.menu("editLower")).toBe(0);
    expect(sample.get("body", "value")).toBe("buy milk and eggs");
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
  });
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

describe("Todo (Code)", () => {
  test("Main.run() builds a window in code; each() keeps a row per Todo; signals count", async () => {
    const project = loadProject("todo-code.wrench");
    expect(project.forms).toEqual([]);
    const sample = await run(project);
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.windows).toHaveLength(1);
    const { window, request } = sample.windows[0]!;
    expect(request.title).toBe("Todo");
    expect(request.bodySize).toEqual({ width: 380, height: 300 });

    const all = <T extends WidgetNode>(of: abstract new (...a: never[]) => T): T[] => {
      const out: T[] = [];
      const walk = (n: WidgetNode) => {
        if (n instanceof of) out.push(n as T);
        n.childNodes.forEach(walk);
      };
      walk(window);
      return out;
    };
    const boxes = () => all(Checkbox).map((b) => [b.getText(), b.isChecked()]);
    const left = () =>
      all(Text)
        .map((l) => l.getText())
        .find((t) => t.endsWith("left"));
    const button = (text: string, nth = 0) => all(Button).filter((b) => b.getText() === text)[nth]!;
    const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
    expect(boxes()).toEqual([
      ["Draw a window in code", false],
      ["Keep a list in a Signal", false],
      ["Tick things off", false],
    ]);
    expect(left()).toBe("3 things left");

    // Enter adds what was typed, and empties the field.
    const entry = all(Input)[0]!;
    await sample.emit({ type: "input", id: entry.id, value: "  Buy milk " });
    await sample.emit({
      type: "key",
      id: entry.id,
      kind: "down",
      key: "Enter",
      code: "Enter",
      repeat: false,
      composing: false,
      modifiers,
    });
    expect(boxes().at(-1)).toEqual(["Buy milk", false]);
    expect(entry.getValue()).toBe("");
    expect(left()).toBe("4 things left");

    // Ticking one counts it done; its row (and tick) survive another change.
    const first = all(Checkbox)[0]!;
    await sample.click(first);
    expect(left()).toBe("3 things left");
    await sample.click(button("Remove", 1));
    expect(boxes()).toEqual([
      ["Draw a window in code", true],
      ["Tick things off", false],
      ["Buy milk", false],
    ]);
    expect(all(Checkbox)[0]).toBe(first);
    expect(left()).toBe("2 things left");

    await sample.click(button("Clear Done"));
    expect(boxes()).toEqual([
      ["Tick things off", false],
      ["Buy milk", false],
    ]);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Sticky Notes (G3's made-app sample)", () => {
  test("files, a scheme, a verb and one window per note", async () => {
    const project = loadProject("sticky-notes.wrench");
    // What Make App stamps: its own file type, a scheme, a New row, the tray,
    // a verb.
    expect(project.project.app).toMatchObject({
      scheme: "sticky",
      opens: ["sticky"],
      creates: [{ label: "Sticky Note", type: "sticky" }],
      closeToTray: true,
      verbs: [{ name: "newNote", args: [{ name: "text", type: "string" }], returns: "string" }],
    });
    const files = new Map([["/Home/Documents/Sticky Notes/Groceries.sticky", "eggs"]]);
    const sample = await run(project, { files });
    const { trayIcons } = await import("../../sdk/system/tray/internal/model.ts");
    const icon = () => trayIcons.get().find((i) => i.id === "droplet:Test:notes");
    try {
      // Form_Load put its icon in the tray, with its menu.
      expect(icon()?.spec.get().label).toBe("Sticky Notes");
      expect(sample.shown()).toEqual(["Board"]);
      // A double-clicked note: its own window, found again by its key.
      const groceries = "/Home/Documents/Sticky Notes/Groceries.sticky";
      await sample.deliver({ kind: "open", paths: [groceries] });
      await sample.deliver({ kind: "open", paths: [groceries] });
      expect(sample.copies().map((c) => [c.key, c.shown])).toEqual([[groceries, true]]);
      expect(sample.controlOf(sample.copies()[0]!.id, "body", "value")).toBe("eggs");
      // sticky:new and the verb each make a note file and open it.
      await sample.deliver({ kind: "url", url: "sticky:new", scheme: "sticky", rest: "new" });
      const made = await sample.tell("newNote", { text: "call Ada" });
      expect(made).toBe("/Home/Documents/Sticky Notes/Note 2.sticky");
      expect(files.get("/Home/Documents/Sticky Notes/Note 1.sticky")).toBe("");
      expect(files.get(made as string)).toBe("call Ada");
      expect(sample.copies().map((c) => c.key)).toEqual([
        groceries,
        "/Home/Documents/Sticky Notes/Note 1.sticky",
        made,
      ]);
      // Typing in a note saves it.
      const note = sample.copies()[2]!.id;
      sample.type("c_body~3", "value", "call Ada at 5");
      expect(await sample.fire("c_body~3", "Input")).toBe(0);
      expect(files.get(made as string)).toBe("call Ada at 5");
      expect(note).toBe("f_note~3");
      // The board lists the notes.
      await sample.fire("newButton", "Click");
      expect(sample.get("status", "text")).toBe("4 notes");
    } finally {
      sample.vm.dispose();
    }
  });
});

describe("Contacts library and Phone Book", () => {
  test("the library runs on its own and lists its contacts", async () => {
    const files = new Map([
      ["/Home/Documents/Contacts.json", JSON.stringify([{ name: "Ada", phone: "555-0101" }])],
    ]);
    const sample = await run(loadProject("contacts-library.wrench"), { files });
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("cards", "options")).toBe("Ada — 555-0101");
    sample.vm.dispose();
  });

  test("Phone Book adds and searches through the imported Contacts class", async () => {
    const files = new Map<string, string>();
    const sample = await run(loadProject("phone-book.wrench"), {
      ...sampleOptions("phone-book.wrench"),
      files,
    });
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("status", "text")).toBe("0 contacts");
    for (const [name, phone] of [
      ["Ada Lovelace", "555-0101"],
      ["Grace Hopper", "555-0199"],
    ]) {
      sample.type("nameText", "value", name!);
      sample.type("phoneText", "value", phone!);
      expect(await sample.fire("addButton", "Click")).toBe(0);
    }
    expect(sample.get("status", "text")).toBe("2 contacts");
    // The library wrote them where it keeps them.
    expect(JSON.parse(files.get("/Home/Documents/Contacts.json")!)).toHaveLength(2);
    sample.type("searchText", "value", "grace");
    expect(await sample.fire("searchText", "Input")).toBe(0);
    expect(sample.get("cards", "options")).toBe("Grace Hopper — 555-0199");
    expect(sample.get("status", "text")).toBe("1 contact");
    sample.vm.dispose();
  });

  test("a missing library stops the run at its import", async () => {
    await expect(
      run(loadProject("phone-book.wrench"), { file: "/Home/Documents/Phone Book.wrench" }),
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

describe("Poster (a VectorCanvas document app, G7.7)", () => {
  test("a new poster has its heading; a drag moves a shape as one step; Delete removes it", async () => {
    const PATH = "/Home/Library/Poster/Drafts/Untitled poster.poster";
    const files = new Map([[PATH, ""]]);
    const sample = await run(loadProject("poster.wrench"), { files, documentPath: PATH });
    expect(sample.vm.errors()).toEqual([]);
    const doc = sample.document()!;
    const shapes = () => doc.value as Record<string, { x: number; y: number; kind: string }>;
    expect(Object.keys(shapes()).sort()).toEqual(["poster", "s1", "s2", "s3"]);
    expect(sample.get("status", "text")).toBe("3 shapes");
    // Drag the circle (its box is 340,190 96x96) by 20, 10.
    const pointer = (phase: string, x: number, y: number) =>
      sample.fire("canvas", "VectorPointer", { phase, x, y, button: 0, buttons: 1 });
    expect(await pointer("down", 380, 230)).toBe(0);
    expect(await pointer("move", 400, 240)).toBe(0);
    expect(shapes().s3).toMatchObject({ x: 340, y: 190 });
    expect(await pointer("up", 400, 240)).toBe(0);
    expect(shapes().s3).toMatchObject({ x: 360, y: 200 });
    // Delete (on the canvas) removes the selected shape.
    expect(await sample.fire("canvas", "KeyDown", { keyCode: 46, key: "Delete" })).toBe(0);
    expect(Object.keys(shapes()).sort()).toEqual(["poster", "s1", "s2"]);
    expect(sample.get("status", "text")).toBe("2 shapes");
    sample.vm.dispose();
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
    expect(sample.get("status", "text")).toBe("400 × 280, 0 strokes");
    const mouse = (event: string, x: number, y: number) =>
      sample.fire("pad", event, { button: "left", x, y });
    // (A press and a release: a one-point stroke. A synthetic move would
    // reach the Artboard's handle check, which measures the real layout.)
    expect(await mouse("MouseDown", 10, 10)).toBe(0);
    expect(await mouse("MouseUp", 10, 10)).toBe(0);
    expect(value().k1).toMatchObject({ color: "#1d3557", width: 3, points: [10, 10] });
    expect(sample.get("status", "text")).toBe("400 × 280, 1 stroke");
    // The fill tool fills the paper.
    expect(await sample.fire("fillButton", "Click")).toBe(0);
    expect(await mouse("MouseDown", 50, 50)).toBe(0);
    expect(value().page!.paper).toBe("#1d3557");
    expect(await sample.exportAs("svg", value())).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="280" viewBox="0 0 400 280">\n' +
        '<rect width="100%" height="100%" fill="#1d3557"/>\n' +
        '<polyline points="10,10" fill="none" stroke="#1d3557" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>\n' +
        "</svg>\n",
    );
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

describe("Memo (a rich-text document app, G7.4)", () => {
  test("the page shows the file's HTML; an edit sets the document; Export writes a page", async () => {
    const { replaceDocumentValue } = await import("../../sdk/gui/internal/document.ts");
    const PATH = "/Home/Documents/Memo/Letter.memo";
    const files = new Map([[PATH, "<p>Dear Ada,</p>"]]);
    const sample = await run(loadProject("memo.wrench"), { files, documentPath: PATH });
    expect(sample.vm.errors()).toEqual([]);
    const doc = sample.document()!;
    expect(doc.value).toBe("<p>Dear Ada,</p>");
    replaceDocumentValue(doc, "<p>Dear Bob,</p>");
    await tick();
    expect(await sample.exportAs("html", "<p>Hi</p>")).toBe(
      '<!doctype html>\n<meta charset="utf-8">\n<title>Memo</title>\n<p>Hi</p>\n',
    );
    sample.vm.dispose();
  });
});

describe("Jotter (a document app, G7.1)", () => {
  test("the window shows its file; typing sets the document; content from elsewhere shows", async () => {
    const { replaceDocumentValue } = await import("../../sdk/gui/internal/document.ts");
    const PATH = "/Home/Documents/Jotter/Shopping.jot";
    const files = new Map([[PATH, "eggs"]]);
    const sample = await run(loadProject("jotter.wrench"), { files, documentPath: PATH });
    expect(sample.vm.errors()).toEqual([]);
    expect(sample.get("body", "value")).toBe("eggs");
    const doc = sample.document()!;
    expect([doc.name, doc.isDraft, doc.edited]).toEqual(["Shopping.jot", false, false]);

    sample.type("body", "value", "eggs, milk");
    expect(await sample.fire("body", "Input")).toBe(0);
    expect([doc.value, doc.edited, files.get(PATH)]).toEqual(["eggs, milk", true, "eggs, milk"]);

    // Undo, a restored version, a collaborator: the form shows it.
    replaceDocumentValue(doc, "bread");
    await tick();
    expect(sample.get("body", "value")).toBe("bread");

    // Export ▸ Web Page is the program's Exports.html (G7.2).
    expect(await sample.exportAs("html", "a < b & c")).toBe(
      "<!doctype html>\n<pre>a &lt; b &amp; c</pre>\n",
    );
    sample.vm.dispose();
  });
});

describe("Shopping List", () => {
  test("two runs on one YoreLink: the host's tray Share hosts, a copy with the invite joins, the Store's records cross by id both ways, and undo is each side's own", async () => {
    const sessions = createTestSessionHub();
    const host = await run(loadProject("shopping-list.wrench"), { sessions, screenName: "Ada" });
    let peer: Awaited<ReturnType<typeof run>> | null = null;
    try {
      expect(host.vm.errors()).toEqual([]);
      expect(host.get("status", "text")).toBe("connected · 1 here · 0 items");
      host.type("entry", "value", "Milk");
      await host.fire("entry", "KeyDown", { key: "Enter" });
      expect(host.vm.errors()).toEqual([]);
      let rows = host.rows("list");
      expect(
        rows.map((r) => [host.get(r.boughtBox!, "text"), host.get(r.whoLabel!, "text")]),
      ).toEqual([["Milk", "Ada"]]);
      // The invite the Share… sheet shows (posted as the Share was made).
      host.vm.reset();
      await host.vm.interpret("System.print(Forms.ShoppingForm.share.invite)", { library: true });
      const invite = host.vm.output().trim();
      expect(invite.startsWith("yorelink:")).toBe(true);
      // Grace runs the same project with the invite in the Share's Invite row.
      const project = loadProject("shopping-list.wrench");
      const joined = {
        ...project,
        forms: project.forms.map((f) => ({
          ...f,
          doc: setTrayField(f.doc, "t_share", "invite", invite),
        })),
      };
      peer = await run(joined, { sessions, screenName: "Grace" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peer.vm.errors()).toEqual([]);
      expect(peer.get("status", "text")).toBe("connected · 2 here · 1 items");
      expect(host.get("status", "text")).toBe("connected · 2 here · 1 items");
      rows = peer.rows("list");
      expect(
        rows.map((r) => [peer!.get(r.boughtBox!, "text"), peer!.get(r.whoLabel!, "text")]),
      ).toEqual([["Milk", "Ada"]]);
      // Grace adds Bread and ticks Milk: Ada's form shows both, in place.
      peer.type("entry", "value", "Bread");
      await peer.fire("entry", "KeyDown", { key: "Enter" });
      await peer.click(rows[0]!.boughtBox!);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peer.vm.errors()).toEqual([]);
      rows = host.rows("list");
      expect(
        rows.map((r) => [
          host.get(r.boughtBox!, "text"),
          host.get(r.boughtBox!, "checked"),
          host.get(r.whoLabel!, "text"),
        ]),
      ).toEqual([
        ["Milk", true, "Ada"],
        ["Bread", false, "Grace"],
      ]);
      expect(host.get("status", "text")).toBe("connected · 2 here · 2 items");
      // Ada's undo takes back her own last step (adding Milk), not Grace's
      // tick; Grace sees Milk go.
      await host.vm.interpret(storeHistorySource("f_1", "t_items", "undo"), { library: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(host.vm.errors()).toEqual([]);
      expect(peer.rows("list").map((r) => peer!.get(r.boughtBox!, "text"))).toEqual(["Bread"]);
      expect(host.rows("list").map((r) => host.get(r.boughtBox!, "text"))).toEqual(["Bread"]);
    } finally {
      peer?.vm.dispose();
      host.vm.dispose();
    }
  });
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
