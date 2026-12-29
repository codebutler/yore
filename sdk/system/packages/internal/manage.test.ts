import { expect, test } from "bun:test";
import { bindAppRuntime, registerService } from "../../apps.ts";
import { createAppRuntime } from "../../apps/internal/app-runtime.ts";
import type { AppManifest } from "../../apps/internal/app-registry-types.ts";
import { RemoteAppGone, bindRemoteAppsHost } from "../../../platform/remote-apps.ts";
import { runningElsewhere, runningOwner, stopRunningOwner } from "./manage.ts";

function makeRuntime(catalog: Record<string, AppManifest>) {
  return createAppRuntime({
    catalog,
    events: {
      processesChanged() {},
      servicesChanged() {},
      onWindowClosed: () => () => {},
    },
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
    windows: {
      showHideMilliseconds: 0,
      close: () => Promise.resolve(true),
    },
    createFactoryContext: () => ({}) as never,
    loadDevelopmentHost: () => Promise.reject(new Error("unused")),
  });
}

test("runningOwner consults service usesPackage so removing an inactive engine package does not quit Linux", async () => {
  const runtime = makeRuntime({
    linux: {
      label: "Linux",
      kind: "app",
      packages: ["linux", "linux-debian"],
      load: () => Promise.resolve({}),
    },
  });
  const unbind = bindAppRuntime(runtime);
  try {
    let activeEngine: "debian" | "mmu" | null = "mmu";
    registerService("linux", {
      isActive: () => activeEngine !== null,
      usesPackage: (pkgId) => {
        if (!activeEngine) return false;
        return pkgId === "linux-debian" ? activeEngine === "debian" : activeEngine !== "debian";
      },
    });
    expect(runningOwner("linux")).toBe("linux");
    expect(runningOwner("linux-debian")).toBeNull();

    activeEngine = "debian";
    expect(runningOwner("linux")).toBeNull();
    expect(runningOwner("linux-debian")).toBe("linux");

    activeEngine = null;
    expect(runningOwner("linux")).toBeNull();
    expect(runningOwner("linux-debian")).toBeNull();
  } finally {
    unbind();
    await runtime.dispose();
  }
});

test("an app in a process of its own is asked to quit, and its package stays unless it does", async () => {
  const runtime = makeRuntime({
    atlas: {
      label: "Atlas",
      kind: "app",
      packages: ["atlas-1992"],
      load: () => Promise.resolve({}),
    },
    omnia: { label: "Omnia", kind: "app", packages: ["omnia"], load: () => Promise.resolve({}) },
  });
  let up = true;
  let answer: () => Promise<{ value: unknown }> = () => Promise.resolve({ value: null });
  const asked: string[] = [];
  const unbind = bindAppRuntime(runtime);
  const others = bindRemoteAppsHost({
    place: () => "elsewhere",
    running: (ids) => Promise.resolve(new Set(ids.filter((id) => id === "atlas" && up))),
    start: () => Promise.reject(new Error("Nothing is started to remove a package")),
    call: (id, { operation }) => {
      asked.push(`${id} ${operation}`);
      return answer();
    },
    kill: () => Promise.reject(new Error("An app is never ended for its package")),
  });
  try {
    expect([...(await runningElsewhere(["atlas-1992", "omnia"]))]).toEqual(["atlas-1992"]);
    // One that is not running is not asked.
    expect(await stopRunningOwner("omnia")).toBe(true);
    expect(asked).toEqual([]);
    // The user cancelled its save prompt: it answers, and still runs.
    expect(await stopRunningOwner("atlas-1992")).toBe(false);
    expect(asked).toEqual(["atlas quit"]);
    // It does not answer.
    answer = () => new Promise(() => {});
    expect(await stopRunningOwner("atlas-1992", 20)).toBe(false);
    // It is gone before it can answer.
    answer = () => {
      up = false;
      return Promise.reject(new RemoteAppGone("atlas quit before it answered"));
    };
    expect(await stopRunningOwner("atlas-1992")).toBe(true);
    // One that refuses the call is not taken for one that quit.
    up = true;
    answer = () => Promise.reject(new Error("refused"));
    expect(
      await stopRunningOwner("atlas-1992").catch((error: unknown) => (error as Error).message),
    ).toBe("refused");
  } finally {
    others();
    unbind();
    await runtime.dispose();
  }
}, 20_000);
