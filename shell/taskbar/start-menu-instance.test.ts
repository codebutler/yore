import { expect, test } from "bun:test";
import { Box, type Surface } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { createStartMenu, type StartMenuDependencies } from "./start-menu-instance.ts";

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
    vfsList: async () => [],
    vfsStat: async () => null,
    mkAlias: async () => ({}) as Awaited<ReturnType<StartMenuDependencies["mkAlias"]>>,
    isSharedPath: () => false,
    appContextItems: () => [],
    glyphForEntry: () => "px-folder",
    openEntry: () => {},
    lockScreen: () => {},
    showLogOffDialog: () => {},
    openRunDialog: () => {},
    onMetaTap: () => () => {},
    onOpened: () => {},
    isAppInputCaptured: () => false,
    onGlobalKeys: (callback) => host.keyboard.push("toggle", callback, { tier: "global" }),
    isMobile: () => false,
    getEdge: () => "bottom",
    workingArea: () => ({ left: 0, top: 0, right: 1024, bottom: 212 }),
    getIdentity: async () => ({ hostname: "TEST" }),
    isQlPinned: async () => false,
    pinToQuickLaunch: async () => {},
    unpinFromQuickLaunch: async () => {},
    findPinByTarget: async () => null,
    isNarrowViewport: () => false,
    prefersReducedMotion: () => false,
    menuBlink: () => true,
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

test("disposal cancels placement and both stages of the CRT blink", async () => {
  for (const elapsed of [0, 180]) {
    const owner = fixture();
    await owner.menu.toggleStartMenu();
    await settle();
    owner.scheduler.advance(elapsed);
    expect(owner.scheduler.pending).toBeGreaterThan(0);
    owner.menu.dispose();
    expect(owner.environment.mountedRoots).toBe(0);
    expect(owner.scheduler.pending).toBe(0);
    const patches = owner.renderer.batches.length;
    owner.scheduler.advance(1000);
    await settle();
    expect(owner.renderer.batches).toHaveLength(patches);
    owner.environment.dispose();
  }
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
  expect(() => owner.menu.dispose()).toThrow("Start menu disposal failed");
  await settle();
  expect(owner.environment.mountedRoots).toBe(0);
  expect(owner.scheduler.pending).toBe(0);
  owner.environment.dispose();
});
