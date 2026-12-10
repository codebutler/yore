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
    expect(getProxyBinding(80)?.appId).toBe("server");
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

  test("missing proxy → null binding", () => {
    rebuildProxyTable({ calc: {} });
    expect(getProxyBinding(80)).toBeUndefined();
    expect(listProxyBindings()).toEqual([]);
  });

  test("real app proxy manifests register without port conflicts and lazy-load", async () => {
    const [yorenet, buzz, filer, mail] = await Promise.all([
      import("../../../../../apps/settings-yorenet/manifest.ts"),
      import("../../../../../apps/buzz/manifest.ts"),
      import("../../../../../apps/filer/manifest.ts"),
      import("../../../../../apps/mail/manifest.ts"),
    ]);
    rebuildProxyTable({
      "settings-yorenet": yorenet.manifest,
      buzz: buzz.manifest,
      filer: filer.manifest,
      mail: mail.manifest,
    });
    expect(getProxyBinding(80)?.appId).toBe("settings-yorenet");
    expect(getProxyBinding(443)?.appId).toBe("settings-yorenet");
    expect(getProxyBinding(443)?.protocol).toBe("https");
    expect(getProxyBinding(6667)?.appId).toBe("buzz");
    expect(getProxyBinding(5190)?.appId).toBe("buzz");
    expect(getProxyBinding(5640)?.appId).toBe("filer");
    expect(getProxyBinding(25)?.appId).toBe("mail");
    expect(getProxyBinding(587)?.appId).toBe("mail");
    expect(getProxyBinding(143)?.appId).toBe("mail");

    const filerMod = await loadProxy("filer");
    const mailMod = await loadProxy("mail");
    expect(typeof filerMod.handleConnection).toBe("function");
    expect(typeof mailMod.handleConnection).toBe("function");
  });
});
