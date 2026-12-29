import type { ListedMatch } from "./net.ts";
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Box, Button, Canvas, Text, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { DoomLaunch, DoomSession, WadFile } from "../../sdk/lib/doom.ts";

// The app asks for its folders by name: bind the VFS's answers.
let releaseFolders = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

interface Lobby {
  listed(): ListedMatch[];
}
const steps: string[] = [];
const joined: [string, string | null][] = [];
const launches: DoomLaunch[] = [];
let start: (canvas: Canvas, launch: DoomLaunch) => Promise<DoomSession> = () =>
  fixturePromise(() => ({ dispose: () => fixturePromise(() => {}) }));
let readWads: () => Promise<WadFile[]> = () => fixturePromise(() => []);
const lobbyWith = (...matches: ListedMatch[]): Lobby => ({ listed: () => matches });
let lobby: () => Promise<Lobby> = () => fixturePromise(() => lobbyWith());
let hostMatch: () => Promise<unknown> = () => fixturePromise(() => ({ match: "host" }));
let leaveLobby: () => Promise<void> = () =>
  fixturePromise(() => {
    steps.push("lobby");
  });
let leaveMatch: () => Promise<void> = () =>
  fixturePromise(() => {
    steps.push("match");
  });
for (const registration of [
  mock.module("../../sdk/lib/doom.ts", () => ({
    startDoom: (canvas: Canvas, launch: DoomLaunch) => {
      launches.push(launch);
      return start(canvas, launch);
    },
  })),
  mock.module("../../sdk/lib/wasm-fs.ts", () => ({ readVfsTree: () => readWads() })),
  mock.module("./net.ts", () => ({
    joinLobby: () => lobby(),
    hostMatch: () => hostMatch(),
    joinMatch: (matchId: string, hostPubkey: string | null) => {
      joined.push([matchId, hostPubkey]);
      return fixturePromise(() => ({ match: "joined" }));
    },
    leaveLobby: () => leaveLobby(),
    leaveMatch: () => leaveMatch(),
    createGameSocket: () => {
      throw new Error("Mock engine must not open a socket");
    },
  })),
])
  if (registration) await registration;
const { createDoomDriver } = await import("./doom-window.ts");

function deferred<T>() {
  const callbacks: { resolve?: (value: T) => void; reject?: (error: unknown) => void } = {};
  const promise = new Promise<T>((resolve, reject) => {
    callbacks.resolve = resolve;
    callbacks.reject = reject;
  });
  return {
    promise,
    resolve: required(callbacks.resolve, "Deferred resolver"),
    reject: required(callbacks.reject, "Deferred rejecter"),
  };
}
function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
async function microtasks(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}
function fixture() {
  const host = recordingEnvironment();
  const root = new Window({ frame: { name: "doom-controller" } });
  const container = new Box();
  root.child(container);
  host.environment.mount(root);
  const driver = createDoomDriver(container);
  driver.showPicker();
  const click = (label: string) => {
    const button = required(
      nodes(root).find(
        (node): node is Button => node instanceof Button && node.getText() === label,
      ),
      label,
    );
    host.renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 2,
      clientY: 2,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
      modifiers: { ctrl: false, shift: false, alt: false, meta: false },
    });
  };
  return { host, root, driver, click };
}

// These tests use finite deferred capabilities only: no Doom artifacts, WADs,
// engine workers, network rooms or native/GPU boots are loaded.
test("Doom teardown joins an admitted WAD read and refuses a late engine start", async () => {
  const reading = deferred<WadFile[]>();
  readWads = () => reading.promise;
  const f = fixture();
  try {
    const before = launches.length;
    f.click("Single Player");
    const completion = f.driver.teardown();
    expect(f.driver.teardown()).toBe(completion);
    let ended = false;
    const observed = completion.then(() => {
      ended = true;
    });
    await microtasks();
    expect(ended).toBe(false);
    reading.resolve([]);
    await observed;
    expect(launches.length).toBe(before);
    expect(ended).toBe(true);
  } finally {
    reading.resolve([]);
    await f.driver.teardown();
    f.root.dispose();
    f.host.environment.dispose();
    readWads = () => fixturePromise(() => []);
  }
});

test("Doom aborts startup eagerly and joins exact disposal of a late successful session", async () => {
  const startup = deferred<DoomSession>();
  const disposal = deferred<undefined>();
  let disposals = 0;
  const session: DoomSession = {
    dispose() {
      expect(this).toBe(session);
      disposals++;
      return disposal.promise;
    },
  };
  start = () => startup.promise;
  const f = fixture();
  try {
    f.click("Single Player");
    await microtasks();
    const launch = required(launches.at(-1), "Mock startup admitted");
    const completion = f.driver.teardown();
    expect(launch.signal.aborted).toBe(true);
    let ended = false;
    const observed = completion.then(() => {
      ended = true;
    });
    startup.resolve(session);
    await microtasks();
    expect(disposals).toBe(1);
    expect(ended).toBe(false);
    disposal.resolve(undefined);
    await observed;
    expect(ended).toBe(true);
    expect(disposals).toBe(1);
  } finally {
    startup.resolve(session);
    disposal.resolve(undefined);
    await f.driver.teardown();
    f.root.dispose();
    f.host.environment.dispose();
    start = () => fixturePromise(() => ({ dispose: () => fixturePromise(() => {}) }));
  }
});

test("Doom attempts lobby and match cleanup after an exact native session failure", async () => {
  const marker = { source: "session disposal" };
  const disposal = deferred<undefined>();
  start = () =>
    fixturePromise(() => ({
      dispose: () => {
        steps.push("engine");
        return disposal.promise;
      },
    }));
  steps.length = 0;
  const f = fixture();
  try {
    f.click("Single Player");
    await microtasks();
    const completion = f.driver.teardown();
    const observed = completion.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(steps).toEqual(["engine"]);
    disposal.reject(marker);
    expect(await observed).toBe(marker);
    expect(steps).toEqual(["engine", "lobby", "match"]);
  } finally {
    f.root.dispose();
    f.host.environment.dispose();
    start = () => fixturePromise(() => ({ dispose: () => fixturePromise(() => {}) }));
  }
});

const LATE: ListedMatch = {
  matchId: "late",
  hostPubkey: "a".repeat(64),
  hostPeerId: "peer",
  label: "Late match",
  currentPlayers: 1,
  maxPlayers: 4,
  unproven: "",
};

test("Doom joins the matches of hosts that have proven who they are", async () => {
  const f = fixture();
  f.root.visible(true);
  joined.length = 0;
  lobby = () =>
    fixturePromise(() =>
      lobbyWith(LATE, { ...LATE, matchId: "other", label: "DOOM match", unproven: "Unverified" }),
    );
  try {
    f.click("Multi Player");
    f.click("Join Game");
    await microtasks();
    const row = (text: string) =>
      required(
        nodes(f.root).find((node): node is Box => node instanceof Box && node.getText() === text),
        text,
      );
    const press = (text: string) => {
      f.host.renderer.emit({
        type: "press",
        id: row(text).id,
        button: 0,
        clientX: 2,
        clientY: 2,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
        modifiers: { ctrl: false, shift: false, alt: false, meta: false },
      });
    };
    press("DOOM match  (1/4)  Unverified");
    expect(joined).toEqual([]);
    press("Late match  (1/4)");
    await microtasks();
    expect(joined).toEqual([["late", "a".repeat(64)]]);
  } finally {
    await f.driver.teardown();
    f.root.dispose();
    f.host.environment.dispose();
    lobby = () => fixturePromise(() => lobbyWith());
  }
});

test("Doom does not rearm a join scan resolved after leaving its screen", async () => {
  const scanning = deferred<Lobby>();
  let calls = 0;
  lobby = () => (++calls === 1 ? fixturePromise(() => lobbyWith()) : scanning.promise);
  const f = fixture();
  try {
    f.click("Multi Player");
    f.click("Join Game");
    // Both picker stages have Back buttons; select the visible join-stage one
    // by its position in the controller's concrete picker-stage composition.
    const back = nodes(f.root)
      .filter((node): node is Button => node instanceof Button && node.getText() === "Back")
      .at(-1);
    const button = required(back, "Join Back button");
    f.host.renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 2,
      clientY: 2,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 },
      modifiers: { ctrl: false, shift: false, alt: false, meta: false },
    });
    scanning.resolve(lobbyWith(LATE));
    await microtasks();
    expect(
      nodes(f.root)
        .filter((node): node is Text => node instanceof Text)
        .map((node) => node.getText()),
    ).not.toContain("Online — scanning for matches");
    expect(
      nodes(f.root)
        .filter((node): node is Box => node instanceof Box)
        .map((node) => node.getText()),
    ).not.toContain("Late match");
  } finally {
    scanning.resolve(lobbyWith());
    await f.driver.teardown();
    f.root.dispose();
    f.host.environment.dispose();
    lobby = () => fixturePromise(() => lobbyWith());
  }
});

test("Doom quit joins an admitted host request before leaving its eventual network state", async () => {
  const hosting = deferred<unknown>();
  hostMatch = () => hosting.promise;
  steps.length = 0;
  const f = fixture();
  try {
    const before = launches.length;
    f.click("Multi Player");
    f.click("Host Game");
    const completion = f.driver.teardown();
    let ended = false;
    const observed = completion.then(() => {
      ended = true;
    });
    await microtasks();
    expect(steps).toEqual([]);
    expect(ended).toBe(false);
    hosting.resolve({ match: "late host" });
    await observed;
    expect(launches.length).toBe(before);
    expect(steps).toEqual(["lobby", "match"]);
  } finally {
    hosting.resolve(null);
    await f.driver.teardown();
    f.root.dispose();
    f.host.environment.dispose();
    hostMatch = () => fixturePromise(() => ({ match: "host" }));
  }
});

test("Doom retains independent teardown failures and attempts every original cleanup step", async () => {
  const engineFailure = { stage: "engine" };
  const lobbyFailure = { stage: "lobby" };
  const matchFailure = { stage: "match" };
  const disposal = deferred<undefined>();
  const leavingLobby = deferred<undefined>();
  const leavingMatch = deferred<undefined>();
  start = () =>
    fixturePromise(() => ({
      dispose: () => {
        steps.push("engine");
        return disposal.promise;
      },
    }));
  leaveLobby = () => {
    steps.push("lobby");
    return leavingLobby.promise;
  };
  leaveMatch = () => {
    steps.push("match");
    return leavingMatch.promise;
  };
  steps.length = 0;
  const f = fixture();
  try {
    f.click("Single Player");
    await microtasks();
    const completion = f.driver.teardown();
    const observed = completion.then(
      () => undefined,
      (error: unknown) => error,
    );
    disposal.reject(engineFailure);
    await microtasks();
    expect(steps).toEqual(["engine", "lobby"]);
    leavingLobby.reject(lobbyFailure);
    await microtasks();
    expect(steps).toEqual(["engine", "lobby", "match"]);
    leavingMatch.reject(matchFailure);
    const result = await observed;
    expect(result).toBeInstanceOf(AggregateError);
    if (!(result instanceof AggregateError)) throw new Error("Expected aggregate teardown receipt");
    expect(result.errors).toEqual([engineFailure, lobbyFailure, matchFailure]);
  } finally {
    f.root.dispose();
    f.host.environment.dispose();
    start = () => fixturePromise(() => ({ dispose: () => fixturePromise(() => {}) }));
    leaveLobby = () =>
      fixturePromise(() => {
        steps.push("lobby");
      });
    leaveMatch = () =>
      fixturePromise(() => {
        steps.push("match");
      });
  }
});
