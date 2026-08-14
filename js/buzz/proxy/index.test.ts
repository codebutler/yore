import { beforeEach, describe, expect, test } from "bun:test";
import { listServices, resetServicesForTests } from "../../vnet/services.ts";
const { ensureGatewayBuzzListen, IRC_PORT, OSCAR_PORT, resetGatewayBuzzListenForTests } =
  await import("./gateway-listeners.ts");

const ignoreConnection = () => {};

describe("buzz proxy gateway listeners", () => {
  beforeEach(() => {
    resetGatewayBuzzListenForTests();
    resetServicesForTests();
  });

  test("registers only IRC + primary OSCAR ports", () => {
    ensureGatewayBuzzListen(ignoreConnection);
    const ports = listServices().map((svc) => svc.port);
    expect(ports).toEqual([IRC_PORT, OSCAR_PORT]);
    expect(ports).not.toContain(5191);
    expect(ports).not.toContain(5192);
    expect(ports).not.toContain(5193);
  });

  test("is idempotent across repeated calls", () => {
    ensureGatewayBuzzListen(ignoreConnection);
    ensureGatewayBuzzListen(ignoreConnection);
    expect(listServices().map((svc) => svc.port)).toEqual([IRC_PORT, OSCAR_PORT]);
  });
});
