// proxy-http.test.ts
import { describe, expect, test } from "bun:test";
import { readHttpRequest, writeHttpResponse } from "./proxy-http.ts";

function duplexFromBytes(reqBytes: Uint8Array) {
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(reqBytes);
      c.close();
    },
  });
  const chunks: Uint8Array[] = [];
  const writable = new WritableStream<Uint8Array>({
    write(c) {
      chunks.push(c);
    },
  });
  return {
    readable,
    writable,
    out: () => {
      let n = 0;
      for (const c of chunks) n += c.length;
      const out = new Uint8Array(n);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.length;
      }
      return new TextDecoder().decode(out);
    },
  };
}

describe("proxy-http", () => {
  test("parses GET with query and Host", async () => {
    const raw = new TextEncoder().encode(
      "GET /blog?x=2&flag&x=1 HTTP/1.1\r\nHost: alice-a1b2c3d4e5f6789012345678abcdef01.yore.internal\r\n\r\n",
    );
    const { readable } = duplexFromBytes(raw);
    const req = await readHttpRequest(readable);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/blog");
    expect(req.query).toEqual({ x: "1", flag: "" });
    expect(req.search).toBe("x=2&flag&x=1");
    expect(req.headers.host).toContain("alice-");
  });

  test("parses POST body", async () => {
    const raw = new TextEncoder().encode(
      "POST /form HTTP/1.1\r\nHost: x\r\nContent-Length: 7\r\n\r\na=1&b=2",
    );
    const { readable } = duplexFromBytes(raw);
    const req = await readHttpRequest(readable);
    expect(req.method).toBe("POST");
    expect(new TextDecoder().decode(req.body)).toBe("a=1&b=2");
  });

  test("writes 200 response", async () => {
    const d = duplexFromBytes(new Uint8Array());
    await writeHttpResponse(d.writable, { status: 200, body: "hi" });
    const text = d.out();
    expect(text.startsWith("HTTP/1.1 200 OK\r\n")).toBe(true);
    expect(text.endsWith("\r\nhi")).toBe(true);
  });
});

test("GET form encoding decodes spaces, literal plus and UTF-8", async () => {
  const bytes = new TextEncoder().encode(
    "GET /?note=hello+world%2B+caf%C3%A9 HTTP/1.1\r\nHost: test\r\n\r\n",
  );
  const req = await readHttpRequest(
    new ReadableStream({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    }),
  );
  expect(req.query.note).toBe("hello world+ café");
});
