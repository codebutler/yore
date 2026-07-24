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
    async handleConnection() {
      void tag;
    },
  };
}

describe("proxy registry", () => {
  test("distinct ports register; loadProxy invokes thunk once", async () => {
    let loads = 0;
    const apps = {
      server: {
        proxy: {
          identity: "net-fs",
          listen: [
            { port: 80, protocol: "http" },
            { port: 8080, protocol: "http" },
          ],
          dns: { zone: "surf.internal" },
          module: async () => {
            loads++;
            return fakeMod("server");
          },
        },
      },
    };
    rebuildProxyTable(apps);
    expect(getProxyBinding(80)?.appId).toBe("server");
    expect(getProxyBinding(8080)?.protocol).toBe("http");
    expect(listProxyBindings()).toHaveLength(2);
    await loadProxy("server");
    await loadProxy("server");
    expect(loads).toBe(1);
  });

  test("duplicate ports conflict", () => {
    const apps = {
      a: {
        proxy: {
          identity: "net-fs",
          listen: [{ port: 80, protocol: "http" }],
          module: async () => fakeMod("a"),
        },
      },
      b: {
        proxy: {
          identity: "net-fs",
          listen: [{ port: 80, protocol: "http" }],
          module: async () => fakeMod("b"),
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
