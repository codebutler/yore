import { expect, test } from "bun:test";
import { bindAppRuntime, registerService } from "../../apps.ts";
import { createAppRuntime } from "../../apps/internal/app-runtime.ts";
import type { AppManifest } from "../../apps/internal/app-registry-types.ts";
import { runningOwner } from "./manage.ts";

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
