import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Every sample under samples/ is a committed project AND an acceptance
// fixture: it must parse, its generated prelude and form text must compile on
// the real Wren VM, and its handlers must do what the sample promises. The
// host here is an in-memory stand-in for runtime.ts's bridge (same prelude,
// same coercion), so what is asserted is the Wren the user would run.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { RichTextEditor } from "../../sdk/gui/content.ts";
import type { DataTable } from "../../sdk/gui/lists.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
import { type WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { runTests } from "../../sdk/wren/runtime/testing/runner.ts";
import type { TestResult } from "../../sdk/wren/runtime/testing/protocol.ts";
import { snapshotResourceName } from "../../sdk/wren/runtime/testing/snapshots.ts";
import { formArg } from "../../sdk/wren/runtime/prelude.ts";
import { createTestSessionHub } from "../../sdk/wren/runtime/test-session.ts";
import type { TestSessionHub } from "../../sdk/wren/runtime/test-session.ts";
import { stub } from "../../sdk/wren/bindings/define.ts";
import { YoreLink } from "../../sdk/wren/generated/net/yorelink/YoreLink.ts";
import { wrapSession } from "../../sdk/wren/generated/net/yorelink/host.ts";
import { tick } from "../../sdk/wren/test-vm.ts";
import { APPS, bindAppRuntime, type AppManifest } from "../../sdk/system/apps.ts";
import { createAppRuntime } from "../../sdk/system/apps/internal/app-runtime.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { manifest as wrenchManifest } from "./manifest.ts";
import type { AppWindow } from "../../sdk/system/scripting/apps.ts";

import { Button, Checkbox, Input, Text, type ListView } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { PainterCommand } from "../../sdk/platform/drawing/recording-surface.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import { isUnknownArray } from "../../sdk/std/array.ts";
import { dragging } from "../../sdk/gui/internal/drag-drop.ts";

function isFixtureObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function fixtureObject(source: string): Record<string, unknown> {
  const value: unknown = JSON.parse(source);
  if (!isFixtureObject(value)) throw new Error("Expected a serialized fixture object");
  return value;
}
function fixtureRows(source: string): Record<string, unknown>[] {
  const value: unknown = JSON.parse(source);
  if (!isUnknownArray(value) || !value.every(isFixtureObject))
    throw new Error("Expected serialized fixture rows");
  return value;
}

const DIR = new URL("./samples/", import.meta.url);
const LEGACY_DIR = new URL("../../test-fixtures/wrench/legacy-samples/", import.meta.url);
const FIXTURE_DIR = new URL("../../test-fixtures/wrench/", import.meta.url);
const sampleURL = (file: string) => {
  const shipped = new URL(file, DIR);
  return existsSync(shipped) ? shipped : new URL(file, LEGACY_DIR);
};

// Signature tells Wrench what to do (`import "apps" for Wrench`): the
// program's "apps" module is made from the roster, which boot fills.
const releaseApps = !propertyAt(APPS, "wrench")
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
        windows: { showHideMilliseconds: 0, close: () => fixturePromise(() => true) },
        createFactoryContext: () => {
          throw new Error("The samples test does not launch apps");
        },
        loadDevelopmentHost: () => {
          return fixturePromise(() => {
            throw new Error("No development host");
          });
        },
      }),
    )
  : null;
afterAll(() => releaseApps?.());

// The card games import their library as `@libraries/Card Table.wrench`,
// the user's library folder, which the bound filesystem says where it is.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

function loadProject(file: string): ProjectDoc {
  const url =
    file === "star-rating.wrench"
      ? new URL("../../test-fixtures/wrench/star-rating.wrench", import.meta.url)
      : sampleURL(file);
  return parseProject(readFileSync(url, "utf8"));
}

/** A one-form sample's form. */
function load(file: string): WindowDoc {
  return loadProject(file).forms[0].doc;
}

/** Boot a sample the way runtime.ts does, over an in-memory host. */
function run(doc: WindowDoc | ProjectDoc, opts: TestRunOptions = {}) {
  const project: ProjectDoc =
    "forms" in doc ? doc : { ...parseProject(""), forms: [{ id: "f_1", doc }] };
  return startTestRun(project, {
    libraries: new Map([
      [CONTACTS_LIBRARY, readFileSync(sampleURL("contacts-library.wrench"), "utf8")],
      [REVIEW_CONTROLS, readFileSync(sampleURL("review-controls.wrench"), "utf8")],
    ]),
    ...opts,
  });
}

// Where Address Book imports the Contacts library from (sample-catalog.ts
// installs it there when Address Book is opened).
const CONTACTS_LIBRARY = "/Home/Library/wrench/Libraries/Contacts.wrench";

// Where Dinner Review imports the Review Controls pack from (opening it
// installs the pack there, in the Controls folder).
const REVIEW_CONTROLS = "/Home/Library/wrench/Controls/Review Controls.wrench";
const CARD_TABLE_LIBRARY = "/Home/Library/wrench/Libraries/Card Table.wrench";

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
        [REVIEW_CONTROLS, readFileSync(sampleURL("review-controls.wrench"), "utf8")],
      ]),
    };
  if (file !== "address-book.wrench") return {};
  return {
    file: "/Home/Documents/Address Book.wrench",
    libraries: new Map([
      [CONTACTS_LIBRARY, readFileSync(sampleURL("contacts-library.wrench"), "utf8")],
    ]),
  };
}

test("every sample parses, and its prelude and code compile", async () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".wrench"));
  expect(files.sort()).toEqual([
    "20q.wrench",
    "arkanoid.wrench",
    "asteroids.wrench",
    "card-table-library.wrench",
    "chomp.wrench",
    "hearts.wrench",
    "invaders.wrench",
    "mines.wrench",
    "pinball.wrench",
    "reversi.wrench",
    "serpent.wrench",
    "solitaire.wrench",
    "tetris.wrench",
    "tic-tac-toe.wrench",
    "walls.wrench",
  ]);
  // The gallery lists exactly the committed samples.
  const { SAMPLES } = await import("./sample-catalog.ts");
  expect(SAMPLES.map((s) => s.file).sort()).toEqual(files.sort());
  for (const file of files) {
    const sample = await run(loadProject(file), sampleOptions(file));
    expect(sample.vm.errors()).toEqual([]);
    await sample.vm.dispose();
  }
}, 30_000);

test("every sample is in canonical form: parse → write gives the same bytes", () => {
  // Samples hold only non-default values, in the writer's key order, so a
  // save in Wrench leaves an untouched sample byte-identical.
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".wrench"))) {
    const text = readFileSync(sampleURL(file), "utf8");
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

test("Hello's form keeps its three designed controls and Markdown greeting", () => {
  const doc = load("hello.wrench");
  expect(doc.controls.map((c) => c.type)).toEqual(["Text", "Input", "Button"]);
  expect(doc.controls[0].props.format).toBe("markdown");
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
    await sample.vm.dispose();
    appearance.setAccent("blue");
    releaseStorage();
  });
});

test("Stopwatch marks Start as default and Reset as cancel in its design", () => {
  const controls = load("stopwatch.wrench").controls;
  expect(controls.find((c) => c.name === "startButton")?.props.defaultButton).toBe(true);
  expect(controls.find((c) => c.name === "resetButton")?.props.cancelButton).toBe(true);
});

async function addressBookLabels(sample: TestRun): Promise<string[]> {
  const before = sample.vm.output().length;
  await sample.vm.interpret(
    'System.print(Contacts.matching(Windows.Book.rolodex, Windows.Book.search.value).map {|c| c.name.value }.join("\\n"))',
    { library: true },
  );
  expect(sample.vm.errors()).toEqual([]);
  const labels = sample.vm.output().slice(before).trim();
  const rows = labels ? labels.split("\n") : [];
  const countStart = sample.vm.output().length;
  await sample.vm.interpret("System.print(Windows.Book.contacts.visibleRowIds().count)", {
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
      sample.modalDo(() => {
        sample.type("emailText", "value", "");
      });
      sample.modal("okButton", "Click", {}, "Card");
      await sample.fire("addButton", "Click");
      expect(await addressBookLabels(sample)).toEqual(["Ada"]);
      expect(sample.messages).toEqual(["A contact needs a name.", "An email needs an @."]);
      expect(sample.get("deleteButton", "enabled")).toBe(true);
      expect(sample.get("status", "text")).toBe("1 contacts · 0 note words");
      await sample.input("search", "missing");
      expect(await addressBookLabels(sample)).toEqual([]);
      // The picked contact filtered out of the table's Items: the table's
      // linked Selected lets go of it, as every list's does when its item
      // leaves (the Store's selection is what Selected links), so Delete
      // is off until a row is picked again.
      await sample.vm.interpret("System.print(Windows.Book.rolodex.selection.value)", {
        library: true,
      });
      expect(sample.vm.output().trim().split("\n").at(-1)).toBe("null");
      expect(sample.get("deleteButton", "enabled")).toBe(false);
      await sample.input("search", "");
      expect(await addressBookLabels(sample)).toEqual(["Ada"]);
      // The user picks Ada's row: the click reaches the Store's selection.
      const table = (sample as TestRun & { widget(name: string): DataTable }).widget("contacts");
      await sample.click(
        requiredFixtureValue(
          table.rowWidget(table.visibleRowIds()[0]),
          "samples.test.ts:350: expected table.rowWidget(table.visibleRowIds()[0]!)",
        ),
        true,
      );
      expect(sample.get("deleteButton", "enabled")).toBe(true);
      sample.modalDo(() => {
        sample.type("emailText", "value", "ada@lovelace.net");
      });
      sample.modal("okButton", "Click", {}, "Card");
      await sample.fire("editButton", "Click");
      const timeline = () =>
        sample.storeHistory("f_1", "t_rolodex") as {
          steps: { label: string }[];
          position: number;
          reset: { label: string } | null;
        };
      expect(timeline().steps.map((s) => s.label)).toEqual(["Add", "Edit contact"]);
      await sample.vm.interpret("Windows.Book.rolodex.history.undo()", { library: true });
      await sample.settled();
      expect(sample.vm.errors()).toEqual([]);
      expect(timeline().position).toBe(1);
      // persist: the save lands 400 ms after the last change.
      const save = sample.timers().find((t) => t.kind === "after");
      expect(save).toBeDefined();
      await sample.tick(
        requiredFixtureValue(
          save,
          "the Store-bound table follows accepted drafts, selection, undo, persistence and reload requires save",
        ).id,
      );
      // Each record is saved with the stable id it carries on the wire.
      expect(
        fixtureRows(
          requiredFixtureValue(
            files.get("/Home/Documents/Contacts.json"),
            'the Store-bound table follows accepted drafts, selection, undo, persistence and reload requires files.get("/Home/Documents/Contacts.json")',
          ),
        ),
      ).toEqual([
        {
          name: "Ada",
          phone: "",
          email: "",
          notes: "",
          id: expect.stringMatching(/^[a-z0-9]{8,}$/),
        },
      ]);
      // A second contact, then Delete removes the selected one.
      sample.modalDo(() => {
        sample.type("nameText", "value", "Grace");
      });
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
      await sample.vm.dispose();
    }
    // A fresh run reads the file back.
    const again = await run(loadProject("address-book.wrench"), { files });
    try {
      expect(again.vm.errors()).toEqual([]);
      expect(await addressBookLabels(again)).toEqual(["Grace", "Ada"]);
    } finally {
      await again.vm.dispose();
    }
  });
});

describe("20Q", () => {
  test("embeds the complete source catalogue without showing supported words", () => {
    const project = loadProject("20q.wrench");
    const dataNote = new TextDecoder().decode(
      requiredFixtureValue(
        projectResource(project, "20q-DATA.md"),
        'embeds the complete source catalogue without showing supported words requires projectResource(project, "20q-DATA.md")',
      ),
    );
    const license = new TextDecoder().decode(
      requiredFixtureValue(
        projectResource(project, "20q-LICENSE.txt"),
        'embeds the complete source catalogue without showing supported words requires projectResource(project, "20q-LICENSE.txt")',
      ),
    );
    expect(dataNote).toContain("AllenAI's Twenty Questions v1.0 data");
    expect(license).toContain("Apache License");
    const catalogue = fixtureObject(
      new TextDecoder().decode(
        requiredFixtureValue(
          projectResource(project, "20q-catalog.json"),
          'embeds the complete source catalogue without showing supported words requires projectResource(project, "20q-catalog.json")',
        ),
      ),
    );
    expect(catalogue.subjects).toHaveLength(8806);
    expect(catalogue.questions).toHaveLength(24924);
    expect(catalogue.evidence).toHaveLength(78890);
    expect(project.forms[0].doc.controls.map((control) => control.name)).toEqual([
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
      await sample.vm.dispose();
    } finally {
      obstacles.mockRestore();
    }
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
    expect(
      await sample.tick(
        requiredFixtureValue(
          timer,
          "the windowed form uses a toolbar and status bar requires timer",
        ).id,
      ),
    ).toBe(0);
    expect(
      await sample.tick(
        requiredFixtureValue(
          timer,
          "the windowed form uses a toolbar and status bar requires timer",
        ).id,
      ),
    ).toBe(0);
    expect(sample.get("pauseButton", "tooltip")).toBe("New Game");
    expect(
      (await sample.paint("windowBoard", { width: 100, height: 100 })).some(
        (command) => command.op === "drawText" && command.text === "GAME OVER",
      ),
    ).toBe(true);
    expect(await sample.fire("pauseButton", "Click")).toBe(0);
    expect(sample.get("pauseButton", "tooltip")).toBe("Pause");
    expect(sample.vm.errors()).toEqual([]);
    await sample.vm.dispose();
  });
});

test("Tetris embeds its MIDI theme as a windowed app", () => {
  const project = loadProject("tetris.wrench");
  expect(project.project.app.kind).toBe("app");
  expect(projectResource(project, "tetris-theme-a.mid")).toEqual(
    new Uint8Array(readFileSync(new URL("../../music/tetris-theme-a.mid", import.meta.url))),
  );
});

test("Tetris can pause while its synthesizer is still opening", async () => {
  const project = loadProject("tetris.wrench");
  const form = project.forms[0];
  const code = `${form.doc.code.replace("Audio.synth()", "MusicTest.synth()")}
class MusicTest {
  static synth() {
    Windows.Tetris.togglePause_()
    return FakeSynth.new()
  }
}
class FakeSynth {
  construct new() {}
  playSong(song, opts) { Fiber.abort("music started while paused") }
  pauseSong() {}
  resumeSong() {}
  stopSong() {}
  close() {}
}`;
  const sample = await run({
    ...project,
    forms: [{ ...form, doc: { ...form.doc, code } }],
  });
  try {
    await sample.fire("musicButton", "Click");
    expect(sample.get("pauseButton", "tooltip")).toBe("Resume (P)");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
  }
});

test("Tetris can retry music after its synthesizer fails to open", async () => {
  const project = loadProject("tetris.wrench");
  const form = project.forms[0];
  const code = `${form.doc.code.replace("Audio.synth()", "MusicTest.synth()")}
class MusicTest {
  static synth() {
    if (__failed != true) {
      __failed = true
      Fiber.abort("open failed")
    }
    System.print("synth retry")
    return FakeSynth.new()
  }
}
class FakeSynth {
  construct new() {}
  playSong(song, opts) { System.print("playing") }
  pauseSong() {}
  resumeSong() {}
  stopSong() {}
  close() {}
}`;
  const sample = await run({ ...project, forms: [{ ...form, doc: { ...form.doc, code } }] });
  try {
    await sample.fire("musicButton", "Click");
    await sample.fire("musicButton", "Click");
    await sample.fire("musicButton", "Click");
    expect(sample.vm.output()).toContain("synth retry");
  } finally {
    await sample.vm.dispose();
  }
});

test("Tic-Tac-Toe disables Host and Join while a session starts", async () => {
  const base = createTestSessionHub();
  let releaseHost: (() => void) | null = null;
  const waiting = new Promise<void>((resolve) => {
    releaseHost = resolve;
  });
  let hostCalls = 0;
  const sessions: TestSessionHub = {
    ...base,
    user(me) {
      return stub(YoreLink, {
        host: async ({ options }) => {
          hostCalls++;
          await waiting;
          return wrapSession.wrap(base.sessions(me).host(options ?? {}));
        },
        join: ({ invite }) => wrapSession.wrap(base.sessions(me).join(invite)),
      });
    },
  };
  const sample = await run(loadProject("tic-tac-toe.wrench"), { sessions });
  try {
    const first = sample.fire("hostButton", "Click");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sample.get("hostButton", "enabled")).toBe(false);
    expect(sample.get("joinButton", "enabled")).toBe(false);
    const second = sample.fire("hostButton", "Click");
    releaseHost?.();
    await Promise.all([first, second]);
    expect(hostCalls).toBe(1);
    expect(base.hostedBy("ab".repeat(32))).toHaveLength(1);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    releaseHost?.();
    await sample.vm.dispose();
  }
});

test("Tetris and Tic-Tac-Toe guards pass Strict type checking", async () => {
  const { loadWrenLibrary } = await import("../../sdk/wren/language/library.ts");
  const { createWrenLanguageService } = await import("../../sdk/wren/language/service.ts");
  const { wrenchLanguageProvider } = await import("./language-provider.ts");
  const { APP_TABLE } = await import("../../shell/app-table.ts");
  const library = await loadWrenLibrary(
    (path) => Bun.file(new URL(`../../${path}`, import.meta.url)).text(),
    APP_TABLE,
  );
  for (const file of ["tetris.wrench", "tic-tac-toe.wrench"]) {
    const project = loadProject(file);
    const service = createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(() => project),
      typing: () => "strict",
    });
    for (const unit of project.forms)
      expect({
        file,
        diagnostics: service
          .diagnostics(unit.id)
          .filter((diagnostic) => diagnostic.severity !== "info"),
      }).toEqual({ file, diagnostics: [] });
  }
});

describe("Dinner Review (a Controls pack, F15.5)", () => {
  test("places Rating and Scale from the pack it imports; the form hears both", async () => {
    const project = loadProject("dinner-review.wrench");
    // Nothing of its own: both come from the pack.
    expect(project.userControls).toEqual([]);
    const sample = await run(project, sampleOptions("dinner-review.wrench"));
    expect(sample.vm.errors()).toEqual([]);
    // A UserControl on the form, by the control that places it.
    const part = (_unit: string, control: string) => `${project.forms[0].id}/${control}`;
    expect(sample.controlOf(part("u_card", "c_ratings"), "box", "title")).toBe("Food and service");
    expect(sample.controlOf(part("u_card", "c_room"), "box", "title")).toBe("Atmosphere");
    // Stored values reached each one before Load: service's value, noise's
    // forwarded caption and its value through its own setter.
    expect(sample.controlOf(part("u_rating", "c_service"), "score")).toBe("3 / 5");
    expect(sample.controlOf(part("u_rating", "c_service"), "score", "foreground")).toBe("#2463a6");
    expect(sample.controlOf(part("u_scale", "c_noise"), "captionLabel")).toBe("Noise");
    expect(sample.controlOf(part("u_scale", "c_noise"), "amount")).toBe("4");
    expect(sample.get("summary", "text")).toBe("Rate the food and the service.");
    await sample.vm.dispose();
  });
});

describe("Star Rating", () => {
  test("the project designs one Rating control and places it twice", () => {
    const project = loadProject("star-rating.wrench");
    expect(project.userControls.map((u) => u.doc.form.name)).toEqual(["Rating"]);
    expect(project.forms[0].doc.controls.filter((c) => c.type === "Rating").length).toBe(2);
  });

  test("a form's code reaches a placed one's visible, enabled, size, tag, value and color", async () => {
    const project = loadProject("star-rating.wrench");
    const form = project.forms[0];
    const code = form.doc.code.replace(
      "class Form1 is Window {",
      `class Form1 is Window {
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
    expect(sample.controlOf("f_1/c_rating2", "score")).toBe("4 / 5");
    expect(sample.get("foodLabel", "text")).toBe("false false 4 danger");
    // Its size and tag are the placing control's.
    expect(sample.get("serviceLabel", "text")).toBe("200 180 40 4 null");
    // Set from code (not a stored value), its Changed is raised: queued, it
    // is heard once Load has run.
    expect(sample.get("heard", "text")).toBe("Service: 4 of 5");
    await sample.vm.dispose();
  });

  test("a UserControl inside another: the inner one loads first, the form last", async () => {
    const project = loadProject("star-rating.wrench");
    const rating = project.userControls[0];
    const loads = (name: string) => `import "system/dialog" for Dialog
import "gui/toolkit" for Window, WindowLoadEvent

class ${name} is ${name === "Form1" ? "Window" : "UserControl"} {
  onLoad(e as WindowLoadEvent) { Dialog.alert("${name}") }
}
`;
    const pair = {
      id: "u_pair",
      doc: {
        form: { name: "Pair", text: "", width: 200, height: 40, handlers: { Load: "onLoad" } },
        controls: [
          { ...project.forms[0].doc.controls[1], id: "c_inner", name: "inner", x: 0, y: 0 },
        ],
        commands: [],
        titleCommands: [],
        toolbar: { entries: [], labels: "icons" },
        popups: [],
        code: loads("Pair"),
      },
    };
    const form = project.forms[0];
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
              { ...form.doc.controls[1], id: "c_pair", type: "Pair", name: "pair", y: 120 },
            ],
            code: loads("Form1"),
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
    expect(await sample.fire("c_pair/c_inner/c_star2", "Click")).toBe(0);
    expect(sample.controlOf("f_1/c_pair/c_inner", "score")).toBe("2 / 5");
    expect(sample.controlOf("f_1/c_rating1", "score")).toBe("0 / 5");
    await sample.vm.dispose();
  });
});

describe("Arkanoid", () => {
  test("desktop ball hits a window obstacle and moves its window", async () => {
    const screen = await import("../../sdk/system/screen.ts");
    let collapsed = 0;
    let bounds: [number, number, number, number] = [300, 400, 40, 40];
    const window = {
      get bounds() {
        return bounds;
      },
      collapse() {
        return fixturePromise(() => {
          collapsed++;
        });
      },
      setBounds(next: [number, number, number, number]) {
        return fixturePromise(() => {
          bounds = next;
        });
      },
    } as AppWindow;
    const obstacles = spyOn(screen, "obstacles").mockResolvedValue([
      { left: 300, top: 400, width: 40, height: 40, id: "window:calc", kind: "window", window },
    ]);
    try {
      const project = loadProject("arkanoid.wrench");
      const desktop = await run({
        ...project,
        project: { ...project.project, startup: "f_desktop" },
      });
      try {
        await desktop.paint("desktopBoard", { width: 640, height: 480 });
        await desktop.fire("desktopBoard", "MouseDown", { x: 320, y: 300, button: "left" });
        await desktop.frame("desktopBoard", 0.016, { width: 640, height: 480 });
        expect(collapsed).toBe(1);
        expect(bounds.slice(0, 2)).not.toEqual([300, 400]);
        const picture = await desktop.paint("desktopBoard", { width: 640, height: 480 });
        expect(
          picture.some((command) => command.op === "drawText" && command.text === "ARKANOID  1"),
        ).toBe(true);
        expect(desktop.vm.errors()).toEqual([]);
      } finally {
        await desktop.vm.dispose();
      }
    } finally {
      obstacles.mockRestore();
    }
  });
});

describe("Drag and Drop", () => {
  test("fruit moves between the lists by its dragData; Drop decides; the note moves; files list", async () => {
    const doc = load("drag-and-drop.wrench");
    expect(doc.form.allowDrop).toBe(true);
    const byName = (name: string) =>
      requiredFixtureValue(
        doc.controls.find((c) => c.name === name),
        "fruit moves between the lists by its dragData; Drop decides; the note moves; files list requires doc.controls.find((c) => c.name === name)",
      );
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
    // The text each row of a list shows.
    const listed = (name: string) =>
      (sample.widget(name) as ListView)
        .getRowWidgets()
        .map((row) => row.childNodes[0]?.state.content.text)
        .join("\n");
    // Banana, pressed and dragged into the Basket.
    sample.type("fruit", "selectedIndex", 1);
    await sample.fire("fruit", "DragStart", { x: 5, y: 5, serial: 1 });
    expect(dragging(sample.widget("fruit"))).toBe(true);
    sample.widget("fruit").cancelDrag();
    expect(sample.get("fruit", "dragData")).toBe("Banana");
    await sample.fire("basket", "DragOver", { ...from("fruit"), state: "enter" });
    expect(sample.get("basket", "background")).toBe("#fff3b0");
    expect(sample.get("status", "text")).toBe("Drop Banana in basket");
    await sample.fire("basket", "Drop", from("fruit"));
    await sample.fire("fruit", "DragEnd", { dropped: true, target: ref("basket") });
    expect(sample.get("basket", "background")).toBe(null);
    expect(listed("basket")).toBe("Banana");
    expect(listed("fruit")).toBe("Apple\nCherry\nGrape\nMango\nPear");
    expect(sample.get("status", "text")).toBe("Moved Banana to basket");
    // Apple back over its own list (no highlight), then dropped on it: the
    // Drop handler declines, so it stays put.
    sample.type("fruit", "selectedIndex", 0);
    await sample.fire("fruit", "DragStart", { x: 5, y: 5, serial: 2 });
    expect(dragging(sample.widget("fruit"))).toBe(true);
    sample.widget("fruit").cancelDrag();
    await sample.fire("fruit", "DragOver", { ...from("fruit"), state: "enter" });
    expect(sample.get("fruit", "background")).toBe(null);
    await sample.fire("fruit", "Drop", from("fruit"));
    await sample.fire("fruit", "DragEnd", { dropped: true, target: ref("fruit") });
    expect(listed("fruit")).toBe("Apple\nCherry\nGrape\nMango\nPear");
    // Nothing picked: DragStart stops the drag.
    sample.type("basket", "selectedIndex", null);
    await sample.fire("basket", "DragStart", { x: 5, y: 5, serial: 3 });
    expect(dragging(sample.widget("basket"))).toBe(false);
    expect(sample.get("basket", "dragData")).toBe(null);
    // The note, dropped on the form at 300,250 and then on the Basket at 10,10.
    await sample.fire("Window", "Drop", from("sticker"));
    expect([sample.get("sticker", "left"), sample.get("sticker", "top")]).toEqual([245, 235]);
    await sample.fire("basket", "Drop", { ...from("sticker"), x: 10, y: 10 });
    expect([sample.get("sticker", "left"), sample.get("sticker", "top")]).toEqual([145, 33]);
    expect(listed("basket")).toBe("Banana");
    // Files from Filer: on the form and on the Files list.
    const files = (paths: string[]) => ({ x: 1, y: 1, dragSource: null, data: null, paths });
    await sample.fire("Window", "Drop", files(["/Home/Documents/a.txt", "/Home/b.png"]));
    expect(listed("files")).toBe("/Home/Documents/a.txt\n/Home/b.png");
    expect(sample.get("status", "text")).toBe("2 files dropped");
    await sample.fire("files", "Drop", files(["/Home/c.txt"]));
    expect(sample.get("status", "text")).toBe("1 file dropped");
    expect(listed("files")).toBe("/Home/Documents/a.txt\n/Home/b.png\n/Home/c.txt");
    expect(sample.vm.errors()).toEqual([]);
    await sample.vm.dispose();
  });
});

describe("Contacts library and Address Book", () => {
  test("a missing library stops the run at its import", async () => {
    expect(
      startTestRun(loadProject("address-book.wrench"), {
        file: "/Home/Documents/Address Book.wrench",
      }),
    ).rejects.toThrow("There is no project at /Home/Library/wrench/Libraries/Contacts.wrench");
    await Promise.resolve();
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
        if (verb === "setProperty") {
          verbs.setProperty(target, a);
          return;
        }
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
    const form = requiredFixtureValue(
      target.storeOf(target.forms.get()[0].id),
      "signs another project through Wrench's verbs: open, add, set, insert, run requires target.storeOf(target.forms.get()[0].id)",
    );
    const label = form.doc.get().controls[0];
    expect(label.name).toBe("text1");
    expect(label.props.text).toBe("Made by Ada on 2003-09-23");
    expect(label.width).toBe(300);
    expect(form.code.get().split("\n")[0]).toBe("// Made by Ada on 2003-09-23.");
    // Each is a step of that project's own history.
    expect(form.history.timeline().steps.map((s) => s.label)).toContain("Add text1");
    await sample.vm.dispose();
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
    await sample.vm.dispose();
  });
});

test("a named, empty Ledger file stays empty", async () => {
  const path = "/Home/Documents/Ledger/Home.ledger";
  const files = new Map([[path, ""]]);
  const sample = await run(loadProject("ledger.wrench"), { files, documentPath: path });
  try {
    expect(sample.document()?.value).toEqual({});
  } finally {
    await sample.vm.dispose();
  }
});

describe("Consolidated Tasks", () => {
  function controls(sample: TestRun) {
    const all = <T extends WidgetNode>(of: abstract new (...a: never[]) => T): T[] => {
      const out: T[] = [];
      const walk = (node: WidgetNode) => {
        if (node instanceof of) out.push(node);
        node.childNodes.forEach(walk);
      };
      walk(sample.windows[0].window);
      return out;
    };
    return {
      all,
      status: () =>
        requiredFixtureValue(
          all(Text).find((t) => t.getText().includes("done today")),
          'apps/wrench/samples.test.ts requires all(Text) .find((t) => t.getText().includes("done today"))',
        ).getText(),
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
            const entry = ui.all(Input)[0];
            const habit = ui.all(Checkbox)[0];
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
          if (ui) await sample.click(ui.all(Checkbox)[index + 1]);
          else await sample.click(sample.rows("list")[index].doneBox);
        };
        const names: Record<string, [string, string]> = {
          Undo: ["undoEdit", "tasks.undo"],
          Redo: ["redoEdit", "tasks.redo"],
        };
        const command = async (label: string) => {
          if (ui) {
            requiredFixtureValue(
              sample.windows[0].window.command(names[label][1]),
              "apps/wrench/samples.test.ts requires sample.windows[0].window.command(names[label][1])",
            ).run();
            await tick();
            await tick();
          } else {
            await sample.command(names[label][0]);
          }
        };
        expect(status()).toBe("0 of 0 done today · Local");
        const win = ui ? sample.windows[0].window : sample.formWindow();
        const titled = win.getTitleCommands();
        expect(
          titled.map((id) =>
            id === "separator"
              ? id
              : requiredFixtureValue(
                  win.command(id),
                  "apps/wrench/samples.test.ts requires win.command(id)",
                ).getLabel(),
          ),
        ).toEqual(["Undo", "Redo", "separator", "Share Tasks…", "Leave Sharing", "Join Tasks…"]);
        await add("  Buy milk  ");
        await add("Stretch", true);
        await add("   ");
        expect(status()).toBe("0 of 2 done today · Local");
        await check(0);
        await check(1);
        expect(status()).toBe("2 of 2 done today · Local");
        if (ui)
          await sample.click(
            requiredFixtureValue(
              ui.all(Button).find((b) => b.getText() === "Clear Done"),
              'apps/wrench/samples.test.ts requires ui.all(Button).find((b) => b.getText() === "Clear Done")',
            ),
          );
        else await sample.click("clearButton");
        expect(status()).toBe("1 of 1 done today · Local");
        await command("Undo");
        expect(status()).toBe("2 of 2 done today · Local");
        await command("Redo");
        expect(status()).toBe("1 of 1 done today · Local");
        if (ui) expect(ui.all(Text).some((t) => t.getText() === "1 day streak")).toBe(true);
        else expect(sample.get(sample.rows("list")[0].detail, "text")).toBe("1 day streak");
        for (const timer of sample.timers().filter((t) => t.kind === "after"))
          await sample.tick(timer.id);
        const saved = fixtureRows(
          requiredFixtureValue(
            files.get("/Home/Documents/Tasks.json"),
            'apps/wrench/samples.test.ts requires files.get("/Home/Documents/Tasks.json")',
          ),
        );
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ text: "Stretch", recurring: true, days: ["2003-09-23"] });
        expect(sample.vm.errors()).toEqual([]);
        const reopened = await run(loadProject(code ? "tasks-form.wrench" : "tasks-code.wrench"), {
          files,
        });
        expect(code ? reopened.get("status", "text") : controls(reopened).status()).toBe(
          "1 of 1 done today · Local",
        );
        await reopened.vm.dispose();
      } finally {
        await sample.vm.dispose();
      }
    });
  }
});

test("Address Book: search notes, cancel/edit dialog, import/export and multipage printing", async () => {
  const contacts = Array.from({ length: 12 }, (_, i) => ({
    name: `Person ${String(i)}`,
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
    const win = sample.formWindow();
    expect(win.getTitleCommands()).toEqual([
      "file",
      "view",
      "separator",
      "edit.undo",
      "edit.redo",
      "edit.history",
    ]);
    expect(
      requiredFixtureValue(
        win.command("file"),
        'Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires win .command("file")',
      )
        .getChildren()
        .map((c) => c.getLabel()),
    ).toEqual<unknown>(expect.arrayContaining(["Print Contact", "Print Directory"]));
    expect(
      requiredFixtureValue(
        win.command("fileRecent"),
        'Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires win.command("fileRecent")',
      ).isEnabled(),
    ).toBe(false);
    await sample.command("fileOpen");
    // The Recent submenu is code-made rows in a Menu the command holds.
    expect(
      requiredFixtureValue(
        win.command("fileRecent"),
        'Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires win.command("fileRecent")',
      ).isEnabled(),
    ).toBe(true);
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          win.command("fileRecent"),
          'Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires win .command("fileRecent")',
        ).getSubmenu(),
        'Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires win .command("fileRecent")! .getSubmenu()',
      )
        .items()
        .map((m) => m.getText()),
    ).toEqual(["/Home/Documents/import.json"]);
    expect(await addressBookLabels(sample)).toHaveLength(12);
    await sample.input("search", "DINNER");
    expect(await addressBookLabels(sample)).toEqual(["Person 0"]);
    await sample.input("search", "Person 11");
    expect(await addressBookLabels(sample)).toEqual(["Person 11"]);
    await sample.fire("contacts", "KeyDown", { key: "Home" });
    expect(sample.get("editButton", "enabled")).toBe(true);
    sample.modalDo(() => {
      expect(sample.get("nameText", "value")).toBe("Person 11");
    });
    sample.modal("cancelButton", "Click", {}, "Card");
    await sample.fire("editButton", "Click");
    await sample.input("search", "");
    await sample.fire("contacts", "KeyDown", { key: "Home" });
    sample.modalDo(() => {
      sample.type("nameText", "value", "Discard me");
    });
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
    // The Edit popup (a right-click) holds editUpper/editLower; each runs the
    // shared `convert` handler, which tells them apart by `e.command.tag`.
    await sample.fire("Window", "MouseUp", { button: "right", x: 20, y: 20 });
    const [, popup] = requiredFixtureValue(
      sample.popups.at(-1),
      "Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires sample.popups.at(-1)",
    );
    expect(popup.items().map((m) => m.getText())).toEqual(["UPPERCASE", "lowercase"]);
    const notes = async () => {
      sample.vm.reset();
      await sample.vm.interpret("System.print(Windows.Book.rolodex.selection.value.notes.value)", {
        library: true,
      });
      return sample.vm.output().trim();
    };
    expect(await notes()).toBe("Dinner friend and programmer");
    await sample.menu("UPPERCASE");
    expect(await notes()).toBe("DINNER FRIEND AND PROGRAMMER");
    await sample.fire("Window", "MouseUp", { button: "right", x: 20, y: 20 });
    await sample.menu("lowercase");
    expect(await notes()).toBe("dinner friend and programmer");
    await sample.command("fileSave");
    expect(
      fixtureRows(
        requiredFixtureValue(
          files.get("/Home/Documents/export.json"),
          'Address Book: search notes, cancel/edit dialog, import/export and multipage printing requires files.get("/Home/Documents/export.json")',
        ),
      )[0].name,
    ).toBe("Ada");
    await sample.command("printDirectory");
    expect(sample.printed).toHaveLength(1);
    expect(sample.printed[0].pages).toHaveLength(2);
    await sample.command("printContact");
    expect(sample.printed).toHaveLength(2);
    expect(sample.printed[1].pages).toHaveLength(1);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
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
    const doc = requiredFixtureValue(
      sample.document(),
      "Notes: plain/rich document, exports, URL and new-note verb requires sample.document()",
    );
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
    if (typeof path !== "string") throw new Error("Notes new-note verb did not return a path");
    expect(
      fixtureObject(
        requiredFixtureValue(
          files.get(path),
          "Notes: plain/rich document, exports, URL and new-note verb requires files.get(path)",
        ),
      ),
    ).toMatchObject({ text: "Call Ada", rich: false });
    const opened = sample.copies().filter((form) => form.shown);
    expect(opened).toHaveLength(3);
    expect(opened.map((form) => sample.formWindow(form.id).document?.path)).toContain(path);
    // Reopening the same file consumes the intent without making another copy.
    await sample.deliver({ kind: "open", paths: [path] });
    expect(sample.copies().filter((form) => form.shown)).toHaveLength(3);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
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
    await sample.vm.dispose();
  }
});

test("Tasks sharing crosses form/code and leaving restores the guest's local list", async () => {
  const sessions = createTestSessionHub();
  const host = await run(loadProject("tasks-form.wrench"), { sessions });
  let peer: TestRun | null = null;
  try {
    await host.input("entry", "Milk");
    await host.fire("entry", "KeyDown", { key: "Enter" });
    await host.vm.interpret("Windows.TasksForm.model.value.host()", { library: true });
    host.vm.reset();
    await host.vm.interpret("System.print(Windows.TasksForm.model.value.sharing.value.invite)", {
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
    const command = (id: string) =>
      requiredFixtureValue(
        requiredFixtureValue(
          peer,
          "Tasks sharing crosses form/code and leaving restores the guest's local list requires peer",
        ).windows[0].window.command(id),
        "Tasks sharing crosses form/code and leaving restores the guest's local list requires peer!.windows[0].window.command(id)",
      );
    command("tasks.join").run();
    await new Promise((r) => setTimeout(r, 50));
    const boxes = () => {
      const out: Checkbox[] = [];
      const walk = (w: WidgetNode) => {
        if (w instanceof Checkbox) out.push(w);
        w.childNodes.forEach(walk);
      };
      walk(
        requiredFixtureValue(
          peer,
          "Tasks sharing crosses form/code and leaving restores the guest's local list requires peer",
        ).windows[0].window,
      );
      return out;
    };
    expect(boxes().map((b) => b.getText())).toEqual(["Daily habit", "Milk"]);
    await peer.click(boxes()[1]);
    await new Promise((r) => setTimeout(r, 50));
    expect(host.get(host.rows("list")[0].doneBox, "checked")).toBe(true);
    expect(host.get("status", "text")).toBe("1 of 1 done today · connected · 2 here");
    command("tasks.leave").run();
    await new Promise((r) => setTimeout(r, 50));
    expect(boxes().map((b) => b.getText())).toEqual(["Daily habit", "Private task"]);
    expect(
      fixtureRows(
        requiredFixtureValue(
          files.get("/Home/Documents/Tasks.json"),
          'Tasks sharing crosses form/code and leaving restores the guest\'s local list requires files.get("/Home/Documents/Tasks.json")',
        ),
      )[0].text,
    ).toBe("Private task");
    expect(host.vm.errors()).toEqual([]);
    expect(peer.vm.errors()).toEqual([]);
  } finally {
    const peerRetirement = peer?.vm.dispose();
    const hostRetirement = host.vm.dispose();
    await Promise.all([peerRetirement, hostRetirement]);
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
    const doc = requiredFixtureValue(
      sample.document(),
      "Sketchbook: freehand and shapes stay in one document and export together requires sample.document()",
    );
    const value = () => doc.value as Record<string, Record<string, unknown>>;
    expect(value().s1).toMatchObject({ kind: "rect", x: 30, y: 40, w: 70, h: 50 });
    expect(value().k1.points).toEqual([10, 10]);
    const svg = String(await sample.exportAs("svg", value()));
    expect(svg).toContain('<circle cx="10"');
    expect(svg).toContain('<rect x="30" y="40" width="70" height="50"');
    await sample.fire("pencilButton", "Click");
    const picture = await sample.paint("pad");
    expect(picture.some((c) => c.op === "drawRoundRect")).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
  }
});

test("Teapot loads its embedded OBJ through the TypeScript MeshView", async () => {
  const project = loadProject("teapot.wrench");
  const bytes = requiredFixtureValue(
    projectResource(project, "teapot.obj"),
    'Teapot loads its embedded OBJ through the TypeScript MeshView requires projectResource(project, "teapot.obj")',
  );
  const { parseObj } = await import("../../sdk/platform/renderer/obj-model.ts");
  const mesh = parseObj(new TextDecoder().decode(bytes));
  expect(mesh.positions.length / 3).toBe(5408);
  expect(mesh.indices.length / 3).toBe(9216);
  expect(project.modules).toEqual([]);
  const vm = await run(project);
  try {
    expect(vm.vm.errors()).toEqual([]);
  } finally {
    await vm.vm.dispose();
  }
}, 30000);

test("Klondike draw option changes stock draws and keeps the deal intact", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0];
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
    const counts = async () => {
      const before = sample.vm.output().length;
      await sample.vm.interpret("System.print(Windows.Solitaire.stockCounts())", { library: true });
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
    await sample.vm.dispose();
  }
});

test("Solitaire hints do not cycle cards between equivalent piles", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0];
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
    const before = sample.vm.output().length;
    await sample.vm.interpret("System.print(Windows.Solitaire.auditHintCycle())", {
      library: true,
    });
    expect(sample.vm.output().slice(before).trim()).toBe("true");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
  }
});

test("a delayed first canvas frame still starts the Solitaire deal animation", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0];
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
    const motion = async () => {
      const before = sample.vm.output().length;
      await sample.vm.interpret("System.print(Windows.Solitaire.firstDealMotion())", {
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
    await sample.vm.dispose();
  }
});

test("generated Klondike deals can win with draw one and draw three", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0];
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
    const before = sample.vm.output().length;
    await sample.vm.interpret("System.print(Windows.Solitaire.auditDeals())", { library: true });
    expect(sample.vm.output().slice(before).trim()).toBe("true");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
  }
  // Sixteen generated deals take 24–26 seconds on the shared CI runner.
}, 60_000);

test("Solitaire reports proven dead ends without hiding possible moves", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0];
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
    const before = sample.vm.output().length;
    await sample.vm.interpret("System.print(Windows.Solitaire.auditDeadEnds())", { library: true });
    expect(sample.vm.output().slice(before).trim()).toBe("true");
    expect(sample.vm.errors()).toEqual([]);
  } finally {
    await sample.vm.dispose();
  }
});

test("Card Table paints dragged cards last and releases from the pointer position", async () => {
  const source = loadProject("solitaire.wrench");
  const form = source.forms[0];
  const project: ProjectDoc = {
    ...source,
    forms: [
      {
        ...form,
        doc: {
          ...form.doc,
          form: { ...form.doc.form, handlers: { Load: "formLoad" } },
          controls: form.doc.controls.filter((c) => c.name === "board"),
          code: `import "gui/toolkit" for Window
import "gui/pictures" for CanvasPaintEvent
import "@libraries/Card Table.wrench" for CardTable
class Solitaire is Window {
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
    const faces = async () =>
      (await sample.paint("board"))
        .filter(
          (c): c is Extract<PainterCommand, { op: "drawRoundRect" }> =>
            c.op === "drawRoundRect" && c.paint.color === Color.hex("#fdfdfb").toString(),
        )
        .filter((c) => c.y === 20)
        .map((c) => c.x);
    const wasteFaces = (await sample.paint("board"))
      .filter(
        (c): c is Extract<PainterCommand, { op: "drawRoundRect" }> =>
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
    await sample.vm.dispose();
  }
});

describe("project tests", () => {
  const projects = [DIR, LEGACY_DIR, FIXTURE_DIR].flatMap((dir) =>
    readdirSync(dir)
      .filter((file) => file.endsWith(".wrench"))
      .map((file) => [file, dir] as const),
  );
  for (const [file, dir] of projects) {
    const p = parseProject(readFileSync(new URL(file, dir), "utf8"));
    if (!p.tests.length) continue;
    test(
      `${file}: its own tests pass, with every snapshot committed`,
      async () => {
        const results: TestResult[] = [];
        const summary = await runTests({
          project: p,
          files: p.tests,
          // 20Q parses its bundled catalogue in the worker during startup.
          timeoutMs: file === "20q.wrench" ? 15_000 : undefined,
          libraries: new Map([
            [CONTACTS_LIBRARY, readFileSync(sampleURL("contacts-library.wrench"), "utf8")],
            [REVIEW_CONTROLS, readFileSync(sampleURL("review-controls.wrench"), "utf8")],
            [CARD_TABLE_LIBRARY, readFileSync(sampleURL("card-table-library.wrench"), "utf8")],
          ]),
          onResult: (r) => results.push(r),
          snapshots: {
            read: (name) => fixturePromise(() => projectResource(p, snapshotResourceName(name))),
            write: (name) => {
              return fixturePromise(() => {
                throw new Error(`${file} is missing the snapshot "${name}"`);
              });
            },
          },
        }).done;
        expect(
          results
            .filter((r) => r.status !== "pass" && r.status !== "skip")
            .map((r) => `${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`),
        ).toEqual([]);
        expect(summary.passed).toBeGreaterThan(0);
      },
      file === "20q.wrench" ? 60_000 : 30_000,
    );
  }
});
