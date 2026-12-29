import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, spyOn, test } from "bun:test";
import type { KeyInput } from "../../sdk/platform/keyboard.ts";
import { Box, type Surface } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { createStartMenu, type StartMenuDependencies } from "./start-menu-instance.ts";
import { registerTaskbarOverlay } from "./overlay-coordinator.ts";

function fixture(overrides: Partial<StartMenuDependencies> = {}) {
  const host = recordingEnvironment(1024, false);
  const roots: Surface[] = [];
  const mount = host.environment.mount.bind(host.environment);
  host.environment.mount = (root, options) => {
    roots.push(root as Surface);
    return mount(root, options);
  };
  const menu = createStartMenu({
    desktopEnvironment: () => host.environment,
    appsById: {},
    vfsList: () => fixturePromise(() => []),
    vfsStat: () => fixturePromise(() => null),
    desktopFolder: () => "/Home/Desktop",
    mkAlias: () =>
      fixturePromise(() => ({}) as Awaited<ReturnType<StartMenuDependencies["mkAlias"]>>),
    isSharedPath: () => false,
    appContextItems: () => [],
    glyphForEntry: () => "px-folder",
    openEntry: () => {},
    lockScreen: () => {},
    showLogOffDialog: () => {},
    canShutDown: () => false,
    openRunDialog: () => {},
    onMetaTap: () => () => {},
    onOpened: () => {},
    isAppInputCaptured: () => false,
    onGlobalKeys: (callback) =>
      host.keyboard.push(
        "toggle",
        (event) => {
          callback(event);
        },
        { tier: "global" },
      ),
    isMobile: () => false,
    getEdge: () => "bottom",
    workingArea: () => ({ left: 0, top: 0, right: 1024, bottom: 212 }),
    getIdentity: () => fixturePromise(() => ({ hostname: "TEST" })),
    isQlPinned: () => fixturePromise(() => false),
    pinToQuickLaunch: async () => {},
    unpinFromQuickLaunch: async () => {},
    findPinByTarget: () => fixturePromise(() => null),
    isNarrowViewport: () => false,
    onItemHover: () => {},
    controlBounds: () => null,
    scheduleFrame: (callback) => host.scheduler.frame(callback),
    onStartMenuCloseRequest: () => () => {},
    ...overrides,
  });
  return { ...host, menu, roots };
}

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("disposing an in-flight VFS menu cannot mount a late root", async () => {
  let release!: (entries: unknown[]) => void;
  const pending = new Promise<unknown[]>((resolve) => {
    release = resolve;
  });
  const owner = fixture({ vfsList: () => pending });
  const opening = owner.menu.toggleStartMenu();
  owner.menu.dispose();
  release([]);
  await opening;
  expect(owner.roots).toHaveLength(0);
  expect(owner.scheduler.pending).toBe(0);
  owner.environment.dispose();
});

test("disposal cancels pending placement", async () => {
  const owner = fixture();
  await owner.menu.toggleStartMenu();
  await settle();
  expect(owner.scheduler.pending).toBeGreaterThan(0);
  owner.menu.dispose();
  expect(owner.environment.mountedRoots).toBe(0);
  expect(owner.scheduler.pending).toBe(0);
  const patches = owner.renderer.batches.length;
  owner.scheduler.advance(1000);
  await settle();
  expect(owner.renderer.batches).toHaveLength(patches);
  owner.environment.dispose();
});

test("disposing releases exiting roots and keyboard even when a trigger cleanup throws", async () => {
  const owner = fixture({
    onMetaTap: () => () => {
      throw new Error("subscription failed");
    },
  });
  owner.menu.initStartMenu(new Box());
  await owner.menu.toggleStartMenu();
  await settle();
  owner.menu.closeStartMenu();
  expect(owner.environment.mountedRoots).toBe(1);
  expect(() => {
    owner.menu.dispose();
  }).toThrow("Start menu disposal failed");
  await settle();
  expect(owner.environment.mountedRoots).toBe(0);
  expect(owner.scheduler.pending).toBe(0);
  owner.environment.dispose();
});

function key(value: string): KeyInput {
  return {
    kind: "down",
    key: value,
    code: value,
    keyCode: 0,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: false,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  };
}

test("the open Start menu keeps every key from what is behind it", async () => {
  const owner = fixture();
  await owner.menu.toggleStartMenu();
  await settle();
  for (const name of ["Backspace", "ArrowLeft", "z", "Delete"])
    expect(`${name} ${owner.keyboard.dispatch(key(name)).nativeDefault}`).toBe(`${name} suppress`);
  expect(owner.keyboard.dispatch(key("Escape")).nativeDefault).toBe("suppress");
  await settle();
  expect(owner.keyboard.dispatch({ ...key("Backspace"), code: "again" }).nativeDefault).toBe(
    "allow",
  );
  owner.menu.dispose();
  owner.environment.dispose();
});

test("keyboard Run retains its native completion through reentrant menu disposal", async () => {
  let rejectOperation = (_error: unknown): void => {
    throw new Error("executor missing");
  };
  const operation = new Promise<void>((_resolve, reject) => {
    rejectOperation = reject;
  });
  const calls: string[] = [];
  const owner = fixture({
    openRunDialog() {
      calls.push("run");
      owner.menu.dispose();
      return operation;
    },
  });
  await owner.menu.toggleStartMenu();
  await settle();
  const own = spyOn(owner.environment.retirement, "own");
  try {
    owner.keyboard.dispatch(key("r"));
    owner.keyboard.dispatch(key("Enter"));
    expect(calls).toEqual(["run"]);
    expect(own).toHaveBeenCalledWith(operation);
    let complete = false;
    const retirement = owner.environment.retirement.settled();
    const observed = retirement.then(
      () => {
        complete = true;
      },
      () => {
        complete = true;
      },
    );
    await Promise.resolve();
    expect(complete).toBe(false);
    const error = new Error("Run failed");
    rejectOperation(error);
    try {
      await retirement;
      throw new Error("retirement should reject");
    } catch (caught) {
      expect(caught).toBe(error);
    }
    await observed;
  } finally {
    own.mockRestore();
    owner.menu.dispose();
    owner.environment.dispose();
  }
});

test("mobile Start menu skips initial row highlight and closes sibling taskbar overlays on open", async () => {
  const owner = fixture({ isMobile: () => true });
  const closedSiblings: string[] = [];
  const offSibling = registerTaskbarOverlay(owner.environment, "switcher", () => {
    closedSiblings.push("switcher");
  });
  try {
    await owner.menu.toggleStartMenu();
    await settle();
    expect(closedSiblings).toEqual(["switcher"]);
    const main = owner.roots[0];
    expect(main).toBeDefined();
    // Mobile Start menu anchors below the 44px taskbar + safe-area-inset-top.
    expect(main?.state.layout.top).toEqual({
      unit: "calculation",
      left: { unit: "px", value: 44 },
      operator: "add",
      right: { unit: "environment", name: "safe-area-inset-top" },
    });
    // No row starts keyboard-highlighted on mobile before a key is pressed.
    const allNodes = (node: {
      state: { semantics: { selected?: boolean } };
      childNodes: readonly unknown[];
    }): Array<{ state: { semantics: { selected?: boolean } } }> => [
      node,
      ...node.childNodes.flatMap((child) => allNodes(child as typeof node)),
    ];
    const selectedOnOpen = allNodes(main).filter((n) => n.state.semantics.selected === true);
    expect(selectedOnOpen).toHaveLength(0);
  } finally {
    offSibling();
    owner.menu.dispose();
    owner.environment.dispose();
  }
});
