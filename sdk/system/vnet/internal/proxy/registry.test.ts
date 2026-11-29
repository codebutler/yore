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
});
