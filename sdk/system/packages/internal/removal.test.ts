import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { bindAppRuntime, registerService } from "../../apps.ts";
import { createAppRuntime } from "../../apps/internal/app-runtime.ts";
import { setDialogWorkerTransport } from "../../dialog/internal/transport.ts";
import { packages, remove } from "../../packages.ts";
import * as registry from "./registry.ts";
import { removalText } from "./removal.ts";

const undo: (() => unknown)[] = [];
let installed: boolean;
/** What was asked, by its text and its button. */
let asked: string[];
/** The answers to the questions, in turn. */
let answers: (() => boolean | Promise<boolean>)[];
/** What the app's window says to being closed. */
let closes: boolean;
let runtime: ReturnType<typeof createAppRuntime>;

beforeEach(() => {
  installed = true;
  asked = [];
  answers = [];
  closes = true;
  const row: registry.PackageEntry = {
    pkgId: "disk",
    kind: "remote-image",
    title: "Disk",
    bytes: 0,
    version: "1",
    resolve: () => fixturePromise(() => ({ version: "1", bytes: 512, url: "/disk", sha256: "" })),
    status: () =>
      fixturePromise(() =>
        installed
          ? { state: "current", rec: { pkgVersion: "1" } }
          : { state: "missing", rec: null },
      ),
    makeOffline: () => fixturePromise(() => {}),
    remove: () =>
      fixturePromise(() => {
        installed = false;
      }),
    removalNote: "Its files will be deleted.",
  };
  const list = spyOn(registry, "listPackages").mockReturnValue([row]);
  const get = spyOn(registry, "getPackage").mockReturnValue(row);
  runtime = createAppRuntime({
    catalog: {
      player: {
        label: "Player",
        kind: "app",
        packages: ["disk"],
        module: () => fixturePromise(() => ({ create: () => ({}) })),
      },
    },
    events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
    scheduling: {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (t) => {
        clearTimeout(t);
      },
      setInterval: (cb, ms) => setInterval(cb, ms),
      clearInterval: (t) => {
        clearInterval(t);
      },
      scheduleFrame: () => () => {},
    },
    windows: { showHideMilliseconds: 0, close: () => fixturePromise(() => closes) },
    createFactoryContext: () => ({}) as never,
    loadDevelopmentHost: () => Promise.reject(new Error("unused")),
  });
  const unbind = bindAppRuntime(runtime);
  const none = () => fixturePromise(() => null);
  const dialogs = setDialogWorkerTransport({
    alert: () => fixturePromise(() => undefined),
    confirm: (message, options) =>
      fixturePromise(() => {
        asked.push(`${message} [${options.okLabel ?? ""}]`);
        const answer = answers.shift();
        if (!answer) throw new Error(`Not expected: ${message}`);
        return answer();
      }),
    message: none,
    prompt: none,
    openFile: none,
    openFiles: none,
    openFolder: none,
    saveFile: none,
  });
  undo.push(
    dialogs,
    () => runtime.dispose(),
    unbind,
    () => {
      list.mockRestore();
      get.mockRestore();
    },
  );
});

afterEach(async () => {
  for (const step of undo.splice(0)) await step();
});

/** Starts the app, with a window. */
async function startPlayer(): Promise<void> {
  await runtime.loadAppModule("player");
  const { environment } = recordingEnvironment();
  const window = new Window({ frame: { name: "player" } });
  environment.mount(window);
  windowSystem(window).configure({ app: "player", instanceKey: null });
  runtime.registerWindow("player", window);
  undo.push(() => {
    environment.dispose();
  });
}

const running = () => runtime.listRunningProcesses().map((process) => process.id);

// The size is said where nothing runs: with an app to name, the question is long enough.
const PLAIN = "Remove Disk (512 B)? Its files will be deleted. [Remove]";
const RUNNING = "Remove Disk? Its files will be deleted. Player is running. [Quit & Remove]";

test("asks what runs at the moment of the click, not what the row showed", async () => {
  const [row] = await packages();
  expect(row?.running).toBe(false);
  await startPlayer();
  answers = [() => true];
  expect(await remove("disk", { confirm: true })).toBe(true);
  expect(asked).toEqual([RUNNING]);
  expect(running()).toEqual([]);
  expect(installed).toBe(false);
});

test("asks again when the app started while the question was open", async () => {
  answers = [() => startPlayer().then(() => true), () => false];
  expect(await remove("disk", { confirm: true })).toBe(false);
  expect(asked).toEqual([PLAIN, RUNNING]);
  expect(running()).toEqual(["player"]);
  expect(installed).toBe(true);
});

test("keeps the package when the user cancels what the app asks as it quits", async () => {
  await startPlayer();
  closes = false; // "Save changes?" Cancel.
  answers = [() => true];
  expect(await remove("disk", { confirm: true })).toBe(false);
  expect(running()).toEqual(["player"]);
  expect(installed).toBe(true);
});

test("names what runs from the package, and shuts down only that", async () => {
  await startPlayer();
  let machines = ["Mac OS 9"];
  let stops = false;
  registerService("player", {
    isActive: () => false,
    usesPackage: () => machines.length > 0,
    runs: () => machines,
    stop: () =>
      fixturePromise(() => {
        if (stops) machines = [];
        return stops;
      }),
  });
  answers = [() => true, () => true];
  expect(await remove("disk", { confirm: true })).toBe(false);
  expect(installed).toBe(true);
  stops = true;
  expect(await remove("disk", { confirm: true })).toBe(true);
  const question =
    "Remove Disk? Its files will be deleted. Player is running “Mac OS 9”. [Shut Down & Remove]";
  expect(asked).toEqual([question, question]);
  // The app itself goes on.
  expect(running()).toEqual(["player"]);
  expect(installed).toBe(false);
});

test("asks again when more runs than the user was told of", async () => {
  await startPlayer();
  let machines = ["One"];
  registerService("player", {
    isActive: () => false,
    usesPackage: () => machines.length > 0,
    runs: () => machines,
    stop: () =>
      fixturePromise(() => {
        machines = [];
        return true;
      }),
  });
  answers = [
    () => {
      machines = ["One", "Two"];
      return true;
    },
    () => false,
  ];
  expect(await remove("disk", { confirm: true })).toBe(false);
  expect(asked[1]).toContain("Player is running “One” and “Two”.");
  expect(machines).toEqual(["One", "Two"]);
  expect(installed).toBe(true);
});

test("asks again when something else started while the first shut down", async () => {
  await startPlayer();
  let machines = ["One"];
  registerService("player", {
    isActive: () => false,
    usesPackage: () => machines.length > 0,
    runs: () => machines,
    stop: () =>
      fixturePromise(() => {
        machines = machines[0] === "One" ? ["Two"] : [];
        return true;
      }),
  });
  answers = [() => true, () => true];
  expect(await remove("disk", { confirm: true })).toBe(true);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain("Player is running “Two”.");
  expect(installed).toBe(false);
});

test("a second one of the same name is not the one the user was told of", async () => {
  await startPlayer();
  let machines = ["Mac"];
  registerService("player", {
    isActive: () => false,
    usesPackage: () => machines.length > 0,
    runs: () => machines,
    stop: () => fixturePromise(() => true),
  });
  answers = [
    () => {
      machines = ["Mac", "Mac"];
      return true;
    },
    () => false,
  ];
  expect(await remove("disk", { confirm: true })).toBe(false);
  expect(asked[1]).toContain("Player is running “Mac” and “Mac”.");
  expect(installed).toBe(true);
});

test("a program's removal asks only when something would be shut down", async () => {
  await startPlayer();
  answers = [() => false];
  expect(await remove("disk")).toBe(false);
  expect(asked).toEqual([RUNNING]);
  await runtime.quitApp("player");
  expect(await remove("disk")).toBe(true);
  expect(asked).toHaveLength(1);
  expect(await remove("disk", { confirm: true })).toBe(false); // not installed
});

test("says what goes when nothing runs, and what is lost when something does", () => {
  const disc = { title: "Omnia", kind: "disc", bytes: 0, use: null };
  expect(removalText(disc)).toEqual({
    message: "Remove Omnia? It goes to the Trash.",
    okLabel: "Remove",
  });
  expect(removalText({ ...disc, kind: "files" }).message).toBe("Remove Omnia?");
  expect(removalText({ ...disc, bytes: 9 * 1024 * 1024 }).message).toMatch(
    /^Remove Omnia \(9.* MB\)\? It goes to the Trash\.$/,
  );
  const use = { owner: "machines", title: "Machines", runs: ["A", "B", "C"] };
  expect(removalText({ ...disc, use })).toEqual({
    message: "Remove Omnia? Machines is running “A”, “B” and “C”.",
    okLabel: "Shut Down & Remove",
  });
});
