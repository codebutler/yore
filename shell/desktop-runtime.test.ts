import { composeDesktopHostServices } from "./desktop-host-service-composition.ts";
import type { SessionHost } from "../sdk/gui/internal/host-services.ts";
import type { WebContentSessionFactory } from "../sdk/gui/internal/engine-sessions.ts";
import { webContentFactoryOf } from "../sdk/gui/web-content-host.ts";
import assert from "node:assert/strict";
import { requiredProperty } from "../sdk/std/testing/required.ts";
import { fixturePromise } from "../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
import { toExternalLink } from "../sdk/system/urls.ts";
import { viewport, verticalScrollOffset } from "../sdk/platform/viewport.ts";
import { workingArea } from "../sdk/system/windows/internal/index.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingWindowEnvironment } from "../sdk/gui/test-environment.ts";
import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
import { applicationVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import { createNativeVfs } from "../sdk/system/apps/internal/native-app-vfs.ts";
import { APPS, listRunningProcesses } from "../sdk/system/apps.ts";
import {
  bindDesktopWindowSystem,
  createDesktopWindowSystem,
  desktopWindowSystem,
} from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { testHostPlatform } from "./test-host-platform.ts";
import { shortcutPlatform } from "../sdk/gui/shortcuts.ts";
import { openLink } from "../sdk/platform/link-opener.ts";
import { faultFromError } from "../sdk/platform/lifecycle.ts";
import { hostServicesOf, type UiHostServices } from "../sdk/gui/internal/host-services.ts";
import { bindTestStorage } from "../sdk/platform/storage-test-fixture.ts";
import { bindFileSystem, type FileSystemHost } from "../sdk/system/files/internal/files-binding.ts";
import { Window } from "../sdk/gui/toolkit.ts";

async function fixture(hostServices?: UiHostServices | null) {
  const directory = await mkdtemp(join(tmpdir(), "yore-desktop-owner-"));
  const vfs = createNativeVfs({ rootDirectory: directory, catalog: {} });
  await vfs.init();
  // Windows mounted here read back their authored geometry.
  const host =
    hostServices === undefined
      ? recordingWindowEnvironment()
      : recordingWindowEnvironment(320, 240, { host: hostServices });
  return {
    host,
    options: {
      environment: host.environment,
      vfs: applicationVfs(vfs),
      onSuspend: () => () => {},
      platform: testHostPlatform().platform,
    },
    async dispose() {
      host.environment.dispose();
      await vfs.dispose();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("common runtime owns the actual catalog/public bindings, and late shell owners retire immediately", async () => {
  const f = await fixture();
  const owner = await createDesktopRuntime(f.options);
  const calls: string[] = [];
  let reentrant: Promise<void> | null = null;
  try {
    expect(APPS.wrench).toBeUndefined(); // providers have not run yet
    expect(viewport()).toEqual({ width: 320, height: 240 });
    expect(workingArea()).toMatchObject({ width: 320, height: 240 });
    expect(verticalScrollOffset()).toBe(0);
    expect(desktopEnvironment()).toBe(f.host.environment);
    expect(desktopWindowSystem()).toBe(owner.windows);
    expect(
      owner.ownShell(() => {
        calls.push("first");
      }),
    ).toBeUndefined();
    expect(
      owner.ownShell(() => {
        calls.push("second");
        reentrant = owner.dispose();
        expect(
          owner.ownShell(() => {
            calls.push("during");
          }),
        ).toBeUndefined();
        throw new Error("shell release failed");
      }),
    ).toBeUndefined();
    const disposal = owner.dispose();
    expect(owner.dispose()).toBe(disposal);
    expect(
      owner.ownShell(() => {
        calls.push("pending");
      }),
    ).toBeUndefined();
    expect(calls).toEqual(["pending"]);
    expect(disposal).rejects.toThrow("shell release failed");
    await Promise.resolve();
    expect(reentrant).toBe(disposal);
    expect(calls).toEqual(["pending", "second", "during", "first"]);
    expect(
      owner.ownShell(() => {
        calls.push("after");
      }),
    ).toBeUndefined();
    expect(calls.at(-1)).toBe("after");
    expect(() => listRunningProcesses()).toThrow("not been composed");
    expect(() => desktopWindowSystem()).toThrow("not initialized");
    expect(() => desktopEnvironment()).toThrow("not been initialized");
    expect(viewport()).toEqual({ width: 0, height: 0 });
    expect(f.host.environment.disposed).toBe(false);
    const next = await createDesktopRuntime({ ...f.options, scrollY: () => 17 });
    try {
      expect(desktopWindowSystem()).toBe(next.windows);
      expect(viewport()).toEqual({ width: 320, height: 240 });
      expect(verticalScrollOffset()).toBe(17);
      expect(owner.dispose()).toBe(disposal);
      expect(desktopWindowSystem()).toBe(next.windows);
      expect(viewport()).toEqual({ width: 320, height: 240 });
      expect(verticalScrollOffset()).toBe(17);
    } finally {
      await next.dispose();
    }
  } finally {
    await owner.dispose().catch(() => {});
    await f.dispose();
  }
});

test("construction collision rolls back only its acquired environment and allows a clean retry", async () => {
  const f = await fixture();
  const existing = createDesktopWindowSystem(f.host.scheduler);
  const release = bindDesktopWindowSystem(existing);
  try {
    expect(createDesktopRuntime(f.options)).rejects.toThrow("already initialized");
    await Promise.resolve();
    expect(desktopWindowSystem()).toBe(existing);
    expect(existing.disposed).toBe(false);
    expect(() => desktopEnvironment()).toThrow("not been initialized");
    release();
    const retry = await createDesktopRuntime(f.options);
    await retry.dispose();
    expect(f.host.environment.disposed).toBe(false);
  } finally {
    release();
    existing.dispose();
    await f.dispose();
  }
});

test("async shell cleanup settles before public bindings retire and does not skip earlier owners", async () => {
  const f = await fixture();
  const owner = await createDesktopRuntime(f.options);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  expect(
    owner.ownShell(() => {
      calls.push("earlier");
      throw new Error("earlier failed");
    }),
  ).toBeUndefined();
  expect(
    owner.ownShell(async () => {
      calls.push("pending");
      await pending;
      calls.push("settled");
      throw new Error("async failed");
    }),
  ).toBeUndefined();
  try {
    const disposal = owner.dispose();
    const result = disposal.catch((error: unknown) => error);
    await Promise.resolve();
    expect(calls).toEqual(["pending"]);
    expect(desktopWindowSystem()).toBe(owner.windows);
    expect(desktopEnvironment()).toBe(f.host.environment);
    expect(APPS.wrench).toBeUndefined(); // boot has not registered files
    release();
    const failure = await result;
    expect(failure).toBeInstanceOf(AggregateError);
    assert(failure instanceof AggregateError);
    const errors: unknown[] = failure.errors;
    expect(
      errors.map((error) => {
        assert(error instanceof Error);
        return error.message;
      }),
    ).toEqual(["async failed", "earlier failed"]);
    expect(calls).toEqual(["pending", "settled", "earlier"]);
    expect(() => desktopWindowSystem()).toThrow("not initialized");
    let late = false;
    await owner.ownShell(async () => {
      await Promise.resolve();
      late = true;
    });
    expect(late).toBe(true);
  } finally {
    release();
    await owner.dispose().catch(() => {});
    await f.dispose();
  }
});

test("every host's runtime installs the boot policy from its platform values, and releases it", async () => {
  const f = await fixture();
  const host = testHostPlatform({ isApple: true });
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    const owner = await createDesktopRuntime({ ...f.options, platform: host.platform });
    try {
      // Shortcut hints spell the host's keyboard.
      expect(shortcutPlatform()).toBe("mac");
      // A styled-text link has a handler (it is not dropped).
      expect(toExternalLink("help://wren")).toBe("https://desktop.test/#link=help%3A%2F%2Fwren");
      openLink("not-a-url");
      expect(warnings.some(([message]) => String(message).includes("no URL handler"))).toBe(false);
      // An injected fault shows the crash screen; Escape asks the host to restart.
      expect(host.listeners).toBe(2);
      const before = f.host.renderer.mounts.length;
      host.fault(faultFromError(new Error("injected fault")));
      const screen = f.host.renderer.mounts
        .slice(before)
        .find((tree) => tree.root.state.content.elementId === "bsod");
      expect(screen).toBeDefined();
    } finally {
      await owner.dispose();
    }
    expect(shortcutPlatform()).toBe("other");
    expect(host.listeners).toBe(0);
    expect(() => {
      openLink("not-a-url");
    }).toThrow("Link opener is not bound");
    expect(() => toExternalLink("help://wren")).toThrow("Portable link base is not bound");
  } finally {
    console.warn = warn;
    await f.dispose();
  }
});

test("the desktop attaches its host services to an environment that has none", async () => {
  const f = await fixture(null);
  const values = new Map<string, string>([["yore-splitter.mail", "240"]]);
  const releaseStorage = bindTestStorage(values);
  const owner = await createDesktopRuntime(f.options);
  try {
    const services = hostServicesOf(f.host.environment);
    // Panels float while the desktop's window system is up.
    expect(
      requiredFixtureValue(
        services.dockFloat,
        "the desktop attaches its host services to an environment that has none requires services.dockFloat",
      ).available(),
    ).toBe(true);
    // A window built in code and shown in this environment goes on the
    // desktop, as a window of its program.
    const built = new Window().title("Built");
    await built.show(null, undefined, undefined, { app: "notes" }, f.host.environment);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(built.lifecycle).toBe("mounted");
    expect(built.app()).toBe("notes");
    expect(built.getTitle()).toBe("Built");
    built.dispose();
    expect(Object.keys(services).sort()).toEqual([
      "dockFloat",
      "externalFiles",
      "files",
      "sessions",
      "widgetState",
      "windows",
    ]);
    // Widget state is the page's storage, under the widgets' own keys.
    expect(
      requiredFixtureValue(
        services.widgetState,
        "the desktop attaches its host services to an environment that has none requires services.widgetState",
      ).read("yore-splitter.mail"),
    ).toBe("240");
    requiredFixtureValue(
      services.widgetState,
      "the desktop attaches its host services to an environment that has none requires services.widgetState",
    ).write("yore-dock.burst", "saved");
    expect(values.get("yore-dock.burst")).toBe("saved");
    requiredFixtureValue(
      services.widgetState,
      "the desktop attaches its host services to an environment that has none requires services.widgetState",
    ).write("yore-dock.burst", null);
    expect(values.has("yore-dock.burst")).toBe(false);
    // The desktop's own engines; nothing else.
    expect(
      requiredFixtureValue(
        services.sessions,
        "the desktop attaches its host services to an environment that has none requires services.sessions",
      ).engine("doom")?.label,
    ).toBe("DOOM");
    expect(
      requiredFixtureValue(
        services.sessions,
        "the desktop attaches its host services to an environment that has none requires services.sessions",
      ).engine("classicube")?.label,
    ).toBe("ClassiCube");
    expect(
      requiredFixtureValue(
        services.sessions,
        "the desktop attaches its host services to an environment that has none requires services.sessions",
      ).engine("tuxracer")?.label,
    ).toBe("Tux Racer");
    expect(
      requiredFixtureValue(
        services.sessions,
        "the desktop attaches its host services to an environment that has none requires services.sessions",
      ).engine("gecko")?.label,
    ).toBe("Gecko");
    expect(
      requiredFixtureValue(
        services.sessions,
        "the desktop attaches its host services to an environment that has none requires services.sessions",
      ).engine("nonesuch"),
    ).toBeNull();
    expect(webContentFactoryOf(services.sessions)?.label).toBe("Gecko");
    expect(
      requiredFixtureValue(
        services.sessions,
        "the desktop attaches its host services to an environment that has none requires services.sessions",
      ).pdf(),
    ).toBeNull();
    // Files are the file system bound when they are asked (none: rejected).
    expect(
      requiredFixtureValue(
        services.files,
        "the desktop attaches its host services to an environment that has none requires services.files",
      ).fileUrl("/Home/a.png"),
    ).rejects.toThrow("not bound");
    await Promise.resolve();
    const unbind = bindFileSystem({
      list: () => fixturePromise(() => [{ name: "a.png", type: "image" }]),
      readURL: (path: string) => fixturePromise(() => `blob:${path}`),
    } as unknown as FileSystemHost);
    try {
      expect(
        await requiredFixtureValue(
          services.files,
          "the desktop attaches its host services to an environment that has none requires services.files",
        ).fileUrl("/Home/a.png"),
      ).toBe("blob:/Home/a.png");
      expect(
        await requiredFixtureValue(
          services.files,
          "the desktop attaches its host services to an environment that has none requires services.files",
        ).listFolder("/Home"),
      ).toEqual([{ name: "a.png", type: "image" }]);
    } finally {
      unbind();
    }
  } finally {
    await owner.dispose();
    releaseStorage();
    await f.dispose();
  }
  // Storage gone: widget state reads nothing and drops writes, without throwing.
  const services = hostServicesOf(f.host.environment);
  expect(
    requiredFixtureValue(
      services.widgetState,
      "the desktop attaches its host services to an environment that has none requires services.widgetState",
    ).read("yore-splitter.mail"),
  ).toBeNull();
  expect(() => {
    requiredFixtureValue(
      services.widgetState,
      "the desktop attaches its host services to an environment that has none requires services.widgetState",
    ).write("yore-splitter.mail", "1");
  }).not.toThrow();
  // Windows go on the desktop the runtime composes; with the runtime gone
  // there is none, and presenting (or customizing a toolbar) says so.
  const win = new Window();
  expect(() =>
    requiredFixtureValue(
      services.windows,
      "the desktop attaches its host services to an environment that has none requires services.windows",
    ).present(win, { owner: null, title: "x", bodySize: null, position: null }),
  ).toThrow("there is no desktop");
  // Nor can it open a Customize Toolbar sheet.
  expect(
    requiredProperty(
      requiredFixtureValue(
        services.windows,
        "the desktop attaches its host services to an environment that has none requires services.windows",
      ),
      "customizeToolbar",
      "the desktop attaches its host services to an environment that has none requires stable method customizeToolbar",
    ).customizeToolbar(win),
  ).rejects.toThrow("there is no desktop");
  await Promise.resolve();
  // Nor can a panel float.
  expect(
    requiredFixtureValue(
      services.dockFloat,
      "the desktop attaches its host services to an environment that has none requires services.dockFloat",
    ).available(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      services.dockFloat,
      "the desktop attaches its host services to an environment that has none requires services.dockFloat",
    ).open({
      owner: win,
      panel: "p",
      title: "P",
      rect: { x: 0, y: 0, width: 100, height: 100 },
      onClose: () => {},
    }),
  ).rejects.toThrow("there is no desktop");
  await Promise.resolve();
  win.dispose();
});

test("an environment whose host attached its own services keeps them", async () => {
  const f = await fixture();
  const before = hostServicesOf(f.host.environment);
  const owner = await createDesktopRuntime(f.options);
  try {
    expect(hostServicesOf(f.host.environment)).toBe(before);
  } finally {
    await owner.dispose();
    await f.dispose();
  }
});

test("desktop composition snapshots offered methods and invokes them on its session host", () => {
  const reads: string[] = [];
  const receivers: SessionHost[] = [];
  let current: WebContentSessionFactory | null = null;
  function engine(this: SessionHost, _kind: string) {
    receivers.push(this);
    return null;
  }
  function webContent(this: SessionHost) {
    receivers.push(this);
    return current;
  }
  let offeredEngine: SessionHost["engine"] = engine;
  let offeredWebContent: (this: SessionHost) => WebContentSessionFactory | null = webContent;
  // Offer web content first so observable getter order follows object spread,
  // even when the host's property order differs from the interface's.
  const engines = {
    get webContent() {
      reads.push("webContent");
      return offeredWebContent;
    },
    set webContent(value: (this: SessionHost) => WebContentSessionFactory | null) {
      offeredWebContent = value;
    },
    get engine() {
      reads.push("engine");
      return offeredEngine;
    },
    set engine(value: SessionHost["engine"]) {
      offeredEngine = value;
    },
  };
  const services = composeDesktopHostServices(engines);
  const sessions = requiredFixtureValue(services.sessions, "composed sessions");
  expect(reads).toEqual(["webContent", "engine"]);
  expect(sessions).toHaveProperty("engine", engine);
  expect("webContent" in sessions).toBe(false);
  engines.engine = () => {
    throw new Error("replacement engine must not be read");
  };
  engines.webContent = () => {
    throw new Error("replacement web-content method must not be read");
  };
  expect(sessions.engine("test")).toBeNull();
  expect(webContentFactoryOf(sessions)).toBeNull();
  current = {
    label: "Now available",
    start: () => Promise.reject(new Error("lookup must not start a session")),
  };
  expect(webContentFactoryOf(sessions)).toBe(current);
  expect(reads).toEqual(["webContent", "engine"]);
  expect(receivers).toEqual([sessions, sessions, sessions]);
});
