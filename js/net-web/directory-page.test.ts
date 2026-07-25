import { describe, expect, test } from "bun:test";
import {
  hostLooksLikeAddress,
  renderDirectoryPage,
  stripHostPort,
} from "./directory-page.ts";
import { toIpv6, IDENTITY_NET_FS } from "../vnet/cb6-addr.ts";

const KEY_A = "a1b2c3d4e5f6789012345678abcdef01";
const KEY_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("directory-page host helpers", () => {
  test("stripHostPort handles name, v4:port, and [v6]:port", () => {
    expect(stripHostPort("Alice.Surf.Internal")).toBe("alice.surf.internal");
    expect(stripHostPort("10.0.2.1:80")).toBe("10.0.2.1");
    expect(stripHostPort("[fdcb:0:0:2::1]:80")).toBe("fdcb:0:0:2::1");
  });

  test("hostLooksLikeAddress treats missing and IP literals as addresses", () => {
    expect(hostLooksLikeAddress(undefined)).toBe(true);
    expect(hostLooksLikeAddress("")).toBe(true);
    expect(hostLooksLikeAddress("10.0.2.1")).toBe(true);
    expect(hostLooksLikeAddress("10.0.2.1:80")).toBe(true);
    expect(hostLooksLikeAddress("[fdcb:9:1::1]")).toBe(true);
    expect(hostLooksLikeAddress(`alice-${KEY_A}.surf.internal`)).toBe(false);
  });
});

describe("renderDirectoryPage", () => {
  test("lists each hostname with IPv4 gateway and IPv6 cb6", () => {
    const html = renderDirectoryPage({
      servers: [
        { hostname: "Alice", pubkey: KEY_A, isSelf: true },
        { hostname: "bob", pubkey: KEY_B },
      ],
      zone: "surf.internal",
      gatewayIp: "10.0.2.1",
      gatewayIp6: "fdcb:0:0:2::1",
    });
    expect(html).toContain("Surf directory");
    expect(html).toContain("alice");
    expect(html).toContain("you");
    expect(html).toContain(`alice-${KEY_A}.surf.internal`);
    expect(html).toContain("10.0.2.1");
    expect(html).toContain(toIpv6(IDENTITY_NET_FS, KEY_A));
    expect(html).toContain(toIpv6(IDENTITY_NET_FS, KEY_B));
    expect(html).toContain("bob");
  });

  test("empty roster shows placeholder", () => {
    const html = renderDirectoryPage({ servers: [] });
    expect(html).toContain("No sites discovered yet");
  });
});
