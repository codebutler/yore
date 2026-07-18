import { test, expect } from "bun:test";
import { encodeQuery, parseFirstA } from "./dns.ts";

test("encodeQuery builds a well-formed recursive A query", () => {
  const q = encodeQuery("example.com", 0x1234);
  const view = new DataView(q.buffer);
  expect(view.getUint16(0)).toBe(0x1234); // id
  expect(view.getUint16(2)).toBe(0x0100); // RD
  expect(view.getUint16(4)).toBe(1); // qdcount
  // name: 7"example" 3"com" 0
  const enc = new TextEncoder();
  expect([...q.subarray(12, 12 + 13)]).toEqual([
    7,
    ...enc.encode("example"),
    3,
    ...enc.encode("com"),
    0,
  ]);
  const o = 12 + 13;
  expect(view.getUint16(o)).toBe(1); // QTYPE A
  expect(view.getUint16(o + 2)).toBe(1); // QCLASS IN
});

/** Build a DNS response: one question, then the given answers (name = pointer to q). */
function buildResponse(
  name: string,
  answers: { type: number; ttl: number; rdata: number[] }[],
): Uint8Array {
  const q = encodeQuery(name, 0xabcd);
  const qname = q.subarray(12, q.length - 4); // labels + root zero
  const header = new Uint8Array(12);
  const hv = new DataView(header.buffer);
  hv.setUint16(0, 0xabcd);
  hv.setUint16(2, 0x8180); // response, RD+RA
  hv.setUint16(4, 1); // qdcount
  hv.setUint16(6, answers.length); // ancount

  const parts: number[] = [...header, ...qname, 0, 1, 0, 1]; // question: name + A + IN
  for (const a of answers) {
    parts.push(0xc0, 0x0c); // name = compression pointer to the question name (offset 12)
    parts.push((a.type >> 8) & 0xff, a.type & 0xff);
    parts.push(0, 1); // class IN
    parts.push((a.ttl >>> 24) & 0xff, (a.ttl >>> 16) & 0xff, (a.ttl >>> 8) & 0xff, a.ttl & 0xff);
    parts.push((a.rdata.length >> 8) & 0xff, a.rdata.length & 0xff);
    parts.push(...a.rdata);
  }
  return new Uint8Array(parts);
}

test("parseFirstA returns the A record, skipping a leading CNAME", () => {
  const resp = buildResponse("example.com", [
    { type: 5, ttl: 60, rdata: [3, 0x77, 0x77, 0x77, 0xc0, 0x0c] }, // CNAME "www" → pointer
    { type: 1, ttl: 300, rdata: [93, 184, 216, 34] }, // A 93.184.216.34
  ]);
  const a = parseFirstA(resp);
  expect(a).not.toBeNull();
  expect(a?.ip).toBe("93.184.216.34");
  expect(a?.ttl).toBe(300);
});

test("parseFirstA returns null when there is no A record", () => {
  const resp = buildResponse("example.com", [
    { type: 28, ttl: 300, rdata: Array.from({ length: 16 }, () => 0) },
  ]); // AAAA only
  expect(parseFirstA(resp)).toBeNull();
});

test("parseFirstA tolerates a truncated / malformed response", () => {
  expect(parseFirstA(new Uint8Array([0, 0, 0, 0]))).toBeNull();
  expect(parseFirstA(new Uint8Array(0))).toBeNull();
});
