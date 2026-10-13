import { toExternalLink } from "../sdk/system/urls.ts";
import { viewport, verticalScrollOffset } from "../sdk/platform/viewport.ts";
import { workingArea } from "../sdk/system/windows/internal/index.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import { windowPresenter } from "../sdk/gui/internal/window-presenter.ts";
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

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "yore-desktop-owner-"));
  const vfs = createNativeVfs({ rootDirectory: directory, catalog: {} });
  await vfs.init();
  const host = recordingEnvironment();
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
    expect(windowPresenter()).not.toBeNull();
    owner.ownShell(() => {
      calls.push("first");
    });
    owner.ownShell(() => {
      calls.push("second");
      reentrant = owner.dispose();
      owner.ownShell(() => {
        calls.push("during");
      });
      throw new Error("shell release failed");
    });
    const disposal = owner.dispose();
    expect(owner.dispose()).toBe(disposal);
    owner.ownShell(() => {
      calls.push("pending");
    });
    expect(calls).toEqual(["pending"]);
    await expect(disposal).rejects.toThrow("shell release failed");
    expect(reentrant).toBe(disposal);
    expect(calls).toEqual(["pending", "second", "during", "first"]);
    owner.ownShell(() => {
      calls.push("after");
    });
    expect(calls.at(-1)).toBe("after");
    expect(() => listRunningProcesses()).toThrow("not been composed");
    expect(() => desktopWindowSystem()).toThrow("not initialized");
    expect(() => desktopEnvironment()).toThrow("not been initialized");
    expect(windowPresenter()).toBeNull();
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
    await expect(createDesktopRuntime(f.options)).rejects.toThrow("already initialized");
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
  owner.ownShell(() => {
    calls.push("earlier");
    throw new Error("earlier failed");
  });
  owner.ownShell(async () => {
    calls.push("pending");
    await pending;
    calls.push("settled");
    throw new Error("async failed");
  });
  try {
    const disposal = owner.dispose();
    const result = disposal.catch((error: AggregateError) => error);
    await Promise.resolve();
    expect(calls).toEqual(["pending"]);
    expect(desktopWindowSystem()).toBe(owner.windows);
    expect(desktopEnvironment()).toBe(f.host.environment);
    expect(APPS.wrench).toBeUndefined(); // boot has not registered files
    release();
    const failure = await result;
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map((error: Error) => error.message)).toEqual([
      "async failed",
      "earlier failed",
    ]);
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
    expect(() => openLink("not-a-url")).toThrow("Link opener is not bound");
    expect(() => toExternalLink("help://wren")).toThrow("Portable link base is not bound");
  } finally {
    console.warn = warn;
    await f.dispose();
  }
});
