import { fixturePromise } from "../std/testing/promise.ts";
// Quit/relaunch ordering in the app registry. An `openApp` issued while a
// `quitApp` for the same app is still finishing must produce a running app
// afterwards — the pending quit may not tear down the relaunched instance or
// its tray icon. Found while fixing #1131 (Tasks' tray icon after a quit).
import { afterAll, expect, test } from "bun:test";
import { createAppRuntime } from "./apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "./apps/internal/app-registry-types.ts";
import type { WindowClosedSettlement } from "./windows/internal/window-close-events.ts";
import { Window } from "../gui/toolkit.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";

const SHOW_HIDE_MS = 10;
let notifyClosed!: (settlement: WindowClosedSettlement) => void;
const runtime = createAppRuntime({
  catalog: {},
  events: {
    processesChanged() {},
    servicesChanged() {},
    onWindowClosed(handler) {
      notifyClosed = handler;
      return () => {};
    },
  },
  scheduling: {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    scheduleFrame: () => () => {},
  },
  windows: { showHideMilliseconds: SHOW_HIDE_MS, close: () => fixturePromise(() => true) },
  createFactoryContext: () => ({}) as AppFactoryContext, // these factories do not consume context
  loadDevelopmentHost: () => {
    return fixturePromise(() => {
      throw new Error("No development host");
    });
  },
});
const {
  APPS,
  getProc,
  killApp,
  listRunningProcesses,
  openApp,
  quitApp,
  registerDynamicApp,
  registerTrayIcon,
  unregisterTrayIcon,
  registerWindow,
} = runtime;

interface FakeApp {
  created: number;
  quits: number[];
  /** Lifecycle calls in the order they happened ("create:1", "quit:1", …). */
  log: string[];
  /** Instance serial whose tray icon is currently registered, or null. */
  trayOwner: number | null;
}

// A tray-resident app with no windows: show() puts an icon in the tray (as
// Tasks' onShow does). Like sdk/system/tray.ts, the tray is keyed by id, so the
// instance's onQuit removes whatever icon has that id — an onQuit that ran
// after the next generation's show() would take the new icon with it.
function fakeApp(id: string): FakeApp {
  const state: FakeApp = { created: 0, quits: [], log: [], trayOwner: null };
  registerDynamicApp(id, {
    label: id,
    kind: "app",
    module: () =>
      fixturePromise(() => ({
        create() {
          const serial = ++state.created;
          state.log.push(`create:${String(serial)}`);
          let token: object | null = null;
          return {
            show() {
              if (token) return;
              token = {};
              state.log.push(`show:${String(serial)}`);
              state.trayOwner = serial;
              registerTrayIcon(id, token, () => {
                if (state.trayOwner === serial) state.trayOwner = null;
              });
            },
            onQuit() {
              state.log.push(`quit:${String(serial)}`);
              state.quits.push(serial);
              state.trayOwner = null;
            },
          };
        },
      })),
  });
  return state;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SHOW_HIDE_MS + 50));
const running = (id: string) => listRunningProcesses().some((p) => p.id === id);

test("openApp during a pending quitApp relaunches instead of being torn down", async () => {
  const app = fakeApp("fake-quit-then-open");
  await openApp("fake-quit-then-open");
  expect(app.trayOwner).toBe(1);

  const quit = quitApp("fake-quit-then-open");
  const open = openApp("fake-quit-then-open");
  await Promise.all([quit, open]);
  await settle();

  expect(app.log).toEqual(["create:1", "show:1", "quit:1", "create:2", "show:2"]);
  expect(app.trayOwner).toBe(2);
  expect(running("fake-quit-then-open")).toBe(true);
});

test("a quit's deferred teardown never touches a later generation", async () => {
  const app = fakeApp("fake-quit-kill-open");
  await openApp("fake-quit-kill-open");

  const quit = quitApp("fake-quit-kill-open");
  killApp("fake-quit-kill-open"); // tears generation 1 down right now
  await openApp("fake-quit-kill-open");
  await quit;
  await settle();

  expect(app.quits).toEqual([1]);
  expect(app.trayOwner).toBe(2);
  expect(running("fake-quit-kill-open")).toBe(true);
});

test("a dead generation's window-closed signal does not auto-quit its successor", async () => {
  const id = "fake-stale-close";
  const app = fakeApp(id);
  await openApp(id);
  // A window of generation 1, already detached (destroyed by the close flow).
  const host = recordingEnvironment();
  const staleWindow = new Window({ frame: { name: id } });
  host.environment.mount(staleWindow);
  staleWindow.configure({ app: id });
  registerWindow(id, staleWindow);
  killApp(id);

  // Generation 2 is launching: its instance exists, but (like a window whose
  // mount is still in flight) it has no footprint yet.
  APPS[id].module = () =>
    fixturePromise(() => ({
      create() {
        const serial = ++app.created;
        return { onQuit: () => app.quits.push(serial) };
      },
    }));
  await openApp(id);
  expect(app.created).toBe(2);

  notifyClosed({ window: staleWindow, disposition: "detached" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(app.quits).toEqual([1]);
  host.environment.dispose();
});

// A parentless dialog has no window of the app's to follow, so it holds the
// process lifetime instead (Wrench's startup New Project dialog outlived
// killApp("wrench") before it did).
test("a process's lifetime signal aborts when killApp tears it down", async () => {
  const id = "fake-lifetime-kill";
  fakeApp(id);
  await openApp(id);
  const lifetime = getProc(id).signal;
  expect(lifetime.aborted).toBe(false);

  killApp(id);
  expect(lifetime.aborted).toBe(true);

  // The next generation lives on a fresh signal.
  await openApp(id);
  const next = getProc(id).signal;
  expect(next).not.toBe(lifetime);
  expect(next.aborted).toBe(false);
});

test("a process's lifetime signal aborts when quitApp finishes, not before", async () => {
  const id = "fake-lifetime-quit";
  fakeApp(id);
  await openApp(id);
  const lifetime = getProc(id).signal;

  const quit = quitApp(id);
  expect(lifetime.aborted).toBe(false); // the quit's close flow is still running
  await quit;
  expect(lifetime.aborted).toBe(true);
  expect(running(id)).toBe(false);
});

test("a dialog whose owner is already gone never opens and never answers", async () => {
  const { alertDialog, confirmDialog } = await import("./dialog.ts");
  const gone = AbortSignal.abort();
  let answered = false;
  void alertDialog("orphan", { signal: gone }).then(() => (answered = true));
  void confirmDialog("orphan?", { signal: gone }).then(() => (answered = true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(answered).toBe(false);
});

test("an icon named <app>:<name> keeps its app running, a colon in the app id included", () => {
  const id = "droplet:Fake Notes";
  fakeApp(id);
  const token = {};
  registerTrayIcon(`${id}:main`, token);
  expect(running(id)).toBe(true);
  unregisterTrayIcon(`${id}:main`, token);
});

afterAll(() => runtime.dispose());
