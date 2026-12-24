import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import { toIpv6, IDENTITY_YORE } from "../yore6-addr.ts";
import { dispatchProxyConnection } from "./dispatch.ts";
import { getProxyBinding, rebuildProxyTable, resetProxyRegistryForTests } from "./registry.ts";

const KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";

beforeEach(resetProxyRegistryForTests);

describe("lwIP proxy dispatch", () => {
  test("hands the accepted local endpoint to the lazy plugin", async () => {
    let destAddr = "";
    rebuildProxyTable({
      server: {
        proxy: {
          identity: IDENTITY_YORE,
          listen: [{ port: 80, protocol: "http" }],
          module: () =>
            fixturePromise(() => ({
              handleConnection(conn) {
                return fixturePromise(() => {
                  destAddr = conn.destAddr;
                });
              },
            })),
        },
      },
    });
    const address = toIpv6(IDENTITY_YORE, KEY);
    dispatchProxyConnection(
      {
        local: { address, port: 80 },
        remote: { address: "fdcb:a000::2", port: 50000 },
        readable: new ReadableStream(),
        writable: new WritableStream(),
      },
      requireFixture(getProxyBinding(80), "dispatch.test.ts:34: expected getProxyBinding(80)"),
      "neighbor",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(destAddr).toBe(address);
  });
});
