import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { wasmHost } from "../../../platform/wasm.ts";
import { OP, RecordReader, RecordWriter, decodeRecord, encodeRecord } from "./records.ts";
import { createInbox, StationPump } from "./station.ts";
import { AFTERTALK_EXPORTS, AFTERTALK_IMPORTS, AFTERTALK_WASM_URL, loadAfterTalk } from "./wasm.ts";

// A rebuild (vendor/aftertalk/build.sh) that declares an import the loader
// does not know, or drops an export it binds, fails here instead of at a
// user's first Chooser click.
test("aftertalk.wasm declares exactly the imports and exports the loader knows", () => {
  const module = new WebAssembly.Module(readFileSync(AFTERTALK_WASM_URL));
  const imports = WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`);
  expect(imports.slice().sort()).toEqual([...AFTERTALK_IMPORTS].slice().sort());
  const exports = WebAssembly.Module.exports(module).map((e) => e.name);
  expect(exports.slice().sort()).toEqual([...AFTERTALK_EXPORTS].slice().sort());
});

test("records round-trip", () => {
  const payload = new RecordWriter()
    .u8(7)
    .u16(0xbeef)
    .u32(0xdeadbeef)
    .u64(2 ** 40)
    .str("Café")
    .done();
  const bytes = encodeRecord({ id: 9, op: OP.forkRead, status: -5018, payload });
  const record = decodeRecord(bytes);
  expect([record.id, record.op, record.status]).toEqual([9, OP.forkRead, -5018]);
  const r = new RecordReader(record.payload);
  expect([r.u8(), r.u16(), r.u32(), r.u64(), r.str(), r.remaining]).toEqual([
    7,
    0xbeef,
    0xdeadbeef,
    2 ** 40,
    "Café",
    0,
  ]);
  expect(() => decodeRecord(bytes.subarray(0, 20))).toThrow();
  expect(() => r.u8()).toThrow(RangeError);
});

test("a station loads, claims an address and starts a server through the realm's wasm host", async () => {
  const inbox = createInbox();
  const logs: string[] = [];
  const unknownWasi: string[] = [];
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (f) => inbox.frames.push(f),
    event: (r) => inbox.events.push(r),
    volumeCall: (r) => inbox.volumeCalls.push(r),
    log: (level, text) => {
      logs.push(`${String(level)} ${text}`);
      if (text.includes("does not implement")) unknownWasi.push(text);
    },
  });
  const frames: Uint8Array[] = [];
  const pump = new StationPump(wasm, inbox, {
    frame: (f) => frames.push(f),
    volumeCall: () => {
      throw new Error("no volume calls without a volume");
    },
  });
  pump.open(Uint8Array.of(0x02, 0x59, 0x4f, 0x52, 0x45, 0x01), 3);
  const response = await pump.request(
    OP.serverStart,
    new RecordWriter().str("Bun Test").u16(0).done(),
  );
  expect(response.status).toBe(0);
  const r = new RecordReader(response.payload);
  const network = r.u16();
  const node = r.u8();
  expect(node).toBeGreaterThan(0);
  expect(network).toBeGreaterThan(0);
  // It probed for its address with AARP (802.3 + SNAP, to the AppleTalk
  // multicast address) before answering.
  const aarp = frames.filter((f) => f[20] === 0x80 && f[21] === 0xf3);
  expect(aarp.length).toBeGreaterThan(0);
  expect([
    ...requiredFixtureValue(aarp[0], "Expected fixture value in wasm.test.ts").subarray(0, 6),
  ]).toEqual([0x09, 0x00, 0x07, 0xff, 0xff, 0xff]);
  pump.close();
  expect(unknownWasi).toEqual([]);
}, 20_000);
