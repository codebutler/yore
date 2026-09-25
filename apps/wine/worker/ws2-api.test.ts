// ws2-api.test.ts — the ws2_32 surface added for issue #798, driven headless
// against a plain ArrayBuffer "guest memory" and a fake socket client. The real
// WAT side only marshals args, so everything worth asserting lives here: struct
// layouts (hostent/servent/protoent/addrinfo/sockaddr_in), the services and
// protocols tables, byte order, and the failure paths.

import { describe, expect, test } from "bun:test";
import { createWs2Api, writeHostent, WS2_OP, WSA_EXTRA, type Ws2Sock } from "./ws2-api.ts";
import { WSA } from "./winsock.ts";

/** A guest-memory stand-in. Guest and wasm addresses are the same here — the
 *  translation is the WAT's job — so bufWa === bufGuest in these tests. */
function harness(opts: { hostname?: string; sock?: Ws2Sock | null } = {}) {
  const buffer = new ArrayBuffer(64 * 1024);
  const u8 = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const errors: number[] = [];
  const sent: Array<{ fd: number; bytes: Uint8Array }> = [];
  const connects: Array<{ fd: number; host: string; port: number }> = [];
  const sock: Ws2Sock = opts.sock ?? {
    assignAddr: (host) => (host ? 0xfa0aff0a : 0), // 10.255.10.250, LE s_addr
    hostForAddr: () => "example.com",
    setLastError: (e) => errors.push(e),
    connect: (fd, host, port) => {
      connects.push({ fd, host, port });
      return 0;
    },
    send: (fd, bytes) => {
      sent.push({ fd, bytes });
      return bytes.length;
    },
    recv: () => ({ status: 3, bytes: new Uint8Array([1, 2, 3]) }),
  };
  const api = createWs2Api({
    mem: () => buffer,
    sock: () => (opts.sock === null ? null : sock),
    hostname: () => opts.hostname ?? "buttercup",
  });
  const str = (at: number): string => {
    let end = at;
    while (u8[end]) end++;
    return new TextDecoder().decode(u8.slice(at, end));
  };
  const put = (at: number, s: string): void => {
    u8.set(new TextEncoder().encode(s), at);
    u8[at + s.length] = 0;
  };
  return { api, buffer, u8, view, str, put, errors, sent, connects };
}

describe("gethostname", () => {
  test("writes Yore's machine name", () => {
    const h = harness({ hostname: "buttercup" });
    expect(h.api(WS2_OP.GETHOSTNAME, 100, 64, 0, 0, 0)).toBe(0);
    expect(h.str(100)).toBe("buttercup");
  });

  test("fails (WSAEFAULT) when the buffer can't hold the name + NUL", () => {
    const h = harness({ hostname: "buttercup" });
    expect(h.api(WS2_OP.GETHOSTNAME, 100, 9, 0, 0, 0)).toBe(-1);
    expect(h.errors).toContain(WSA_EXTRA.EFAULT);
  });

  test("falls back to 'pc' when the identity has no hostname", () => {
    const h = harness({ hostname: "" });
    h.api(WS2_OP.GETHOSTNAME, 100, 64, 0, 0, 0);
    expect(h.str(100)).toBe("pc");
  });
});

describe("__WSAFDIsSet", () => {
  test("finds a socket in the fd_set and misses one that isn't", () => {
    const h = harness();
    h.view.setUint32(200, 2, true); // fd_count
    h.view.setUint32(204, 7, true);
    h.view.setUint32(208, 9, true);
    expect(h.api(WS2_OP.FD_ISSET, 9, 200, 0, 0, 0)).toBe(1);
    expect(h.api(WS2_OP.FD_ISSET, 7, 200, 0, 0, 0)).toBe(1);
    expect(h.api(WS2_OP.FD_ISSET, 8, 200, 0, 0, 0)).toBe(0);
  });

  test("a NULL set is simply not set", () => {
    const h = harness();
    expect(h.api(WS2_OP.FD_ISSET, 1, 0, 0, 0, 0)).toBe(0);
  });
});

describe("getsockopt", () => {
  test("SO_TYPE reads back SOCK_STREAM and sets *optlen", () => {
    const h = harness();
    h.view.setInt32(304, 4, true); // *optlen in
    expect(h.api(WS2_OP.GETSOCKOPT, 1, 0xffff, 0x1008, 300, 304)).toBe(0);
    expect(h.view.getInt32(300, true)).toBe(1);
    expect(h.view.getInt32(304, true)).toBe(4);
  });

  test("an unknown option reads back 0 rather than trapping", () => {
    const h = harness();
    h.view.setInt32(304, 4, true);
    h.view.setInt32(300, 0x55555555, true);
    expect(h.api(WS2_OP.GETSOCKOPT, 1, 0xffff, 0x0004, 300, 304)).toBe(0);
    expect(h.view.getInt32(300, true)).toBe(0);
  });

  test("rejects a too-small optlen", () => {
    const h = harness();
    h.view.setInt32(304, 2, true);
    expect(h.api(WS2_OP.GETSOCKOPT, 1, 0xffff, 0x1008, 300, 304)).toBe(-1);
    expect(h.errors).toContain(WSA_EXTRA.EFAULT);
  });
});

describe("getservbyname / getservbyport", () => {
  test("http/tcp resolves to port 80 in network order, with s_proto", () => {
    const h = harness();
    h.put(500, "http");
    h.put(520, "tcp");
    const p = h.api(WS2_OP.GETSERVBYNAME, 500, 520, 1024, 1024, 0);
    expect(p).toBe(1024);
    expect(h.str(h.view.getUint32(1024, true))).toBe("http"); // s_name
    expect(h.view.getUint16(1032, true)).toBe(0x5000); // s_port = htons(80)
    expect(h.str(h.view.getUint32(1036, true))).toBe("tcp"); // s_proto
    expect(h.view.getUint32(h.view.getUint32(1028, true), true)).toBe(0); // aliases[0]
  });

  test("the reverse lookup names the port", () => {
    const h = harness();
    h.put(520, "tcp");
    const p = h.api(WS2_OP.GETSERVBYPORT, 0x1700 /* htons(23) */, 520, 1024, 1024, 0);
    expect(p).toBe(1024);
    expect(h.str(h.view.getUint32(1024, true))).toBe("telnet");
  });

  test("an unknown service is NULL + WSANO_DATA, not a trap", () => {
    const h = harness();
    h.put(500, "nosuchservice");
    expect(h.api(WS2_OP.GETSERVBYNAME, 500, 0, 1024, 1024, 0)).toBe(0);
    expect(h.errors).toContain(WSA_EXTRA.NO_DATA);
  });

  test("a mismatched protocol misses (domain is udp)", () => {
    const h = harness();
    h.put(500, "domain");
    h.put(520, "tcp");
    expect(h.api(WS2_OP.GETSERVBYNAME, 500, 520, 1024, 1024, 0)).toBe(0);
  });
});

describe("getprotobyname / getprotobynumber", () => {
  test("tcp ↔ 6", () => {
    const h = harness();
    h.put(500, "tcp");
    expect(h.api(WS2_OP.GETPROTOBYNAME, 500, 1024, 1024, 0, 0)).toBe(1024);
    expect(h.view.getUint16(1032, true)).toBe(6); // p_proto, HOST order
    expect(h.str(h.view.getUint32(1024, true))).toBe("tcp");
    expect(h.api(WS2_OP.GETPROTOBYNUMBER, 17, 2048, 2048, 0, 0)).toBe(2048);
    expect(h.str(h.view.getUint32(2048, true))).toBe("udp");
  });
});

describe("gethostbyaddr", () => {
  test("returns a hostent whose h_addr_list[0] is the address asked about", () => {
    const h = harness();
    h.view.setUint32(600, 0x22d8b85d, true); // 93.184.216.34 as a LE s_addr
    const p = h.api(WS2_OP.GETHOSTBYADDR, 600, 4, 2, 1024, 1024);
    expect(p).toBe(1024);
    expect(h.str(h.view.getUint32(1024, true))).toBe("93.184.216.34"); // h_name
    expect(h.view.getUint16(1032, true)).toBe(2); // h_addrtype = AF_INET
    expect(h.view.getUint16(1034, true)).toBe(4); // h_length
    const list = h.view.getUint32(1036, true);
    expect(h.view.getUint32(h.view.getUint32(list, true), true)).toBe(0x22d8b85d);
  });

  test("IPv6 / a wrong length is NULL + WSAEAFNOSUPPORT", () => {
    const h = harness();
    expect(h.api(WS2_OP.GETHOSTBYADDR, 600, 16, 23, 1024, 1024)).toBe(0);
    expect(h.errors).toContain(WSA_EXTRA.EAFNOSUPPORT);
  });
});

describe("inet_ntop / inet_pton", () => {
  test("round-trips a dotted quad", () => {
    const h = harness();
    h.put(500, "10.0.2.15");
    expect(h.api(WS2_OP.INET_PTON, 2, 500, 600, 0, 0)).toBe(1);
    expect(h.api(WS2_OP.INET_NTOP, 2, 600, 700, 32, 700)).toBe(700);
    expect(h.str(700)).toBe("10.0.2.15");
  });

  test("a malformed presentation form returns 0 (not an error)", () => {
    const h = harness();
    h.put(500, "10.0.2");
    expect(h.api(WS2_OP.INET_PTON, 2, 500, 600, 0, 0)).toBe(0);
  });

  test("inet_ntop refuses a buffer that's too small", () => {
    const h = harness();
    h.view.setUint32(600, 0x22d8b85d, true);
    expect(h.api(WS2_OP.INET_NTOP, 2, 600, 700, 4, 700)).toBe(0);
    expect(h.errors).toContain(WSA_EXTRA.ENOBUFS);
  });
});

describe("getaddrinfo", () => {
  test("fills one AF_INET/SOCK_STREAM result and stores it through *res", () => {
    const h = harness();
    h.put(500, "example.com");
    h.put(520, "80");
    expect(h.api(WS2_OP.GETADDRINFO, 500, 520, 900, 1024, 1024)).toBe(0);
    expect(h.view.getUint32(900, true)).toBe(1024); // *res
    expect(h.view.getInt32(1024 + 4, true)).toBe(2); // ai_family
    expect(h.view.getInt32(1024 + 8, true)).toBe(1); // ai_socktype
    expect(h.view.getInt32(1024 + 16, true)).toBe(16); // ai_addrlen
    expect(h.view.getUint32(1024 + 28, true)).toBe(0); // ai_next
    const addr = h.view.getUint32(1024 + 24, true);
    expect(addr).toBe(1024 + 32);
    expect(h.view.getUint16(addr, true)).toBe(2); // sin_family
    expect(h.u8[addr + 2]).toBe(0); // sin_port hi (80 = 0x0050, network order)
    expect(h.u8[addr + 3]).toBe(80);
    expect(h.view.getUint32(addr + 4, true)).toBe(0xfa0aff0a); // the synthetic addr
    expect(h.str(h.view.getUint32(1024 + 20, true))).toBe("example.com"); // ai_canonname
  });

  test("a named service resolves through the services table", () => {
    const h = harness();
    h.put(500, "example.com");
    h.put(520, "telnet");
    h.api(WS2_OP.GETADDRINFO, 500, 520, 900, 1024, 1024);
    const addr = h.view.getUint32(1024 + 24, true);
    expect(h.u8[addr + 3]).toBe(23);
  });

  test("neither node nor service is WSAHOST_NOT_FOUND", () => {
    const h = harness();
    expect(h.api(WS2_OP.GETADDRINFO, 0, 0, 900, 1024, 1024)).toBe(WSA_EXTRA.HOST_NOT_FOUND);
  });
});

describe("sendto / recvfrom", () => {
  test("the first sendto points the stream at the destination, later ones don't", () => {
    const h = harness();
    h.u8.set([2, 0, 0, 53, 0x0a, 0xff, 0x0a, 0xfa], 400); // sockaddr_in :53
    h.u8.set([0xaa, 0xbb], 500);
    expect(h.api(WS2_OP.SENDTO, 3, 500, 2, 400, 0)).toBe(2);
    expect(h.api(WS2_OP.SENDTO, 3, 500, 2, 400, 0)).toBe(2);
    expect(h.connects).toEqual([{ fd: 3, host: "example.com", port: 53 }]);
    expect(h.sent.length).toBe(2);
  });

  test("recvfrom fills the peer sockaddr and *fromlen", () => {
    const h = harness();
    h.u8.set([2, 0, 0, 53, 0x0a, 0xff, 0x0a, 0xfa], 400);
    h.api(WS2_OP.SENDTO, 3, 500, 2, 400, 0);
    expect(h.api(WS2_OP.RECVFROM, 3, 600, 64, 700, 800)).toBe(3);
    expect(Array.from(h.u8.slice(600, 603))).toEqual([1, 2, 3]);
    expect(h.view.getUint16(700, true)).toBe(2); // sin_family
    expect(h.u8[703]).toBe(53); // sin_port lo
    expect(h.view.getInt32(800, true)).toBe(16); // *fromlen
  });

  test("with the uplink off they fail cleanly instead of trapping", () => {
    const h = harness({ sock: null });
    expect(h.api(WS2_OP.SENDTO, 3, 500, 2, 0, 0)).toBe(-1);
    expect(h.api(WS2_OP.RECVFROM, 3, 600, 64, 0, 0)).toBe(-1);
  });
});

describe("byte order + last error", () => {
  test("WSAHtons/WSAHtonl swap through the out pointer", () => {
    const h = harness();
    expect(h.api(WS2_OP.BYTESWAP, 2, 80, 900, 0, 0)).toBe(0);
    expect(h.view.getUint16(900, true)).toBe(0x5000);
    h.api(WS2_OP.BYTESWAP, 4, 1, 904, 0, 0);
    expect(h.view.getUint32(904, true)).toBe(0x01000000);
  });

  test("WSASetLastError reaches the socket client", () => {
    const h = harness();
    expect(h.api(WS2_OP.SETLASTERROR, WSA.EWOULDBLOCK, 0, 0, 0, 0)).toBe(0);
    expect(h.errors).toContain(WSA.EWOULDBLOCK);
  });

  test("an unknown op is a clean WSAEINVAL, never a throw", () => {
    const h = harness();
    expect(h.api(999, 0, 0, 0, 0, 0)).toBe(-1);
    expect(h.errors).toContain(WSA.EINVAL);
  });
});

describe("writeHostent", () => {
  test("lays out the struct gethostbyname returns (guest-address pointers)", () => {
    const buffer = new ArrayBuffer(4096);
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    // Guest address deliberately != wasm offset, as it is in the real guest.
    writeHostent(buffer, 100, 0x400100, "example.com", 0x22d8b85d);
    expect(view.getUint32(100, true)).toBe(0x400100 + 32); // h_name
    expect(view.getUint32(104, true)).toBe(0x400100 + 28); // h_aliases
    expect(view.getUint16(108, true)).toBe(2);
    expect(view.getUint16(110, true)).toBe(4);
    expect(view.getUint32(112, true)).toBe(0x400100 + 20); // h_addr_list
    expect(view.getUint32(116, true)).toBe(0x22d8b85d); // in_addr
    expect(view.getUint32(120, true)).toBe(0x400100 + 16); // addr_list[0]
    expect(view.getUint32(124, true)).toBe(0); // addr_list[1]
    expect(view.getUint32(128, true)).toBe(0); // aliases[0]
    expect(new TextDecoder().decode(u8.slice(132, 143))).toBe("example.com");
    expect(u8[143]).toBe(0);
  });
});
