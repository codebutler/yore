import { beforeEach, describe, expect, mock, test } from "bun:test";
import { listServices, resetServicesForTests } from "../../vnet/services.ts";

mock.module("./irc/session.ts", () => ({
  handleIrcConnection: async () => {},
}));
mock.module("./oscar/session.ts", () => ({
  handleOscarConnection: async () => {},
}));

const { ensureGatewayBuzzListen, IRC_PORT, OSCAR_PORT, resetGatewayBuzzListenForTests } =
  await import("./index.ts");

describe("buzz proxy gateway listeners", () => {
  beforeEach(() => {
    resetGatewayBuzzListenForTests();
    resetServicesForTests();
  });

  test("registers only IRC + primary OSCAR ports", () => {
    ensureGatewayBuzzListen();
    const ports = listServices().map((svc) => svc.port);
    expect(ports).toEqual([IRC_PORT, OSCAR_PORT]);
    expect(ports).not.toContain(5191);
    expect(ports).not.toContain(5192);
    expect(ports).not.toContain(5193);
  });

  test("is idempotent across repeated calls", () => {
    ensureGatewayBuzzListen();
    ensureGatewayBuzzListen();
    expect(listServices().map((svc) => svc.port)).toEqual([IRC_PORT, OSCAR_PORT]);
  });
});
