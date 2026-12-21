import { fixturePromise } from "../../../../std/testing/promise.ts";
import { describe, expect, test, beforeEach } from "bun:test";
import {
  ProxyPortConflictError,
  rebuildProxyTable,
  loadProxy,
  listProxyBindings,
  getProxyBinding,
  resetProxyRegistryForTests,
} from "./registry.ts";
import type { ProxyModule } from "./types.ts";

beforeEach(() => {
  resetProxyRegistryForTests();
});

function fakeMod(tag: string): ProxyModule {
  return {
    handleConnection() {
      return fixturePromise(() => {
        void tag;
      });
    },
  };
}

describe("proxy registry", () => {
  test("distinct ports register; loadProxy invokes thunk once", async () => {
    let loads = 0;
    const apps = {
      server: {
        proxy: {
          identity: "yore",
          listen: [
            { port: 80, protocol: "http" },
            { port: 8000, protocol: "http" },
          ],
          dns: { zone: "yore.internal" },
          module: () => {
            return fixturePromise(() => {
              loads++;
              return fakeMod("server");
            });
          },
        },
      },
    };
    rebuildProxyTable(apps);
    expect(getProxyBinding(80)?.owner).toBe("server");
    expect(getProxyBinding(8000)?.protocol).toBe("http");
    expect(listProxyBindings()).toHaveLength(2);
    await loadProxy("server");
    await loadProxy("server");
    expect(loads).toBe(1);
  });

  test("duplicate ports conflict", () => {
    const apps = {
      a: {
        proxy: {
          identity: "yore",
          listen: [{ port: 80, protocol: "http" }],
          module: () => fixturePromise(() => fakeMod("a")),
        },
      },
      b: {
        proxy: {
          identity: "yore",
          listen: [{ port: 80, protocol: "http" }],
          module: () => fixturePromise(() => fakeMod("b")),
        },
      },
    };
    expect(() => rebuildProxyTable(apps)).toThrow(ProxyPortConflictError);
  });

  test("an owner that is both an app and a system service is refused", () => {
    const manifest = {
      identity: "yore",
      listen: [{ port: 25, protocol: "smtp" }],
      module: () => fixturePromise(() => fakeMod("x")),
    };
    expect(() =>
      rebuildProxyTable({ yorepost: { proxy: manifest } }, { yorepost: manifest }),
    ).toThrow("both an app and a system service");
  });

  test("missing proxy → null binding", () => {
    rebuildProxyTable({ calc: {} });
    expect(getProxyBinding(80)).toBeUndefined();
    expect(listProxyBindings()).toEqual([]);
  });

  test("real app proxy manifests and the system's register without port conflicts and lazy-load", async () => {
    const [yorenet, buzz, filer, system] = await Promise.all([
      import("../../../../../apps/settings-yorenet/manifest.ts"),
      import("../../../../../apps/buzz/manifest.ts"),
      import("../../../../../apps/filer/manifest.ts"),
      import("./system-proxies.ts"),
    ]);
    rebuildProxyTable(
      {
        "settings-yorenet": yorenet.manifest,
        buzz: buzz.manifest,
        filer: filer.manifest,
      },
      system.SYSTEM_PROXIES,
    );
    expect(getProxyBinding(80)?.owner).toBe("settings-yorenet");
    expect(getProxyBinding(443)?.owner).toBe("settings-yorenet");
    expect(getProxyBinding(443)?.protocol).toBe("https");
    expect(getProxyBinding(6667)?.owner).toBe("buzz");
    expect(getProxyBinding(5190)?.owner).toBe("buzz");
    expect(getProxyBinding(5640)?.owner).toBe("filer");
    expect(getProxyBinding(25)?.owner).toBe("yorepost");
    expect(getProxyBinding(587)?.owner).toBe("yorepost");
    expect(getProxyBinding(143)?.owner).toBe("yorepost");

    const filerMod = await loadProxy("filer");
    const mailMod = await loadProxy("yorepost");
    expect(typeof filerMod.handleConnection).toBe("function");
    expect(typeof mailMod.handleConnection).toBe("function");
  });
});
