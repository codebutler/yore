import { required as requirePresent } from "../sdk/std/testing/required.ts";
// Optional page-side control, NOT an end-to-end Wren benchmark. Inject a bundled
// msgpackr namespace; no dependency or remote runtime fetch is added to pc.
// scripts/prepare-wire-codec-bench.ts creates a self-contained browser module.
import { positiveInteger, summarize } from "./benchmark-stats.ts";

type Codec = { pack(value: unknown): Uint8Array; unpack(bytes: Uint8Array): unknown };
export type Msgpackr = {
  Packr: new (options: {
    useRecords: boolean;
    sequential: boolean;
    mapsAsObjects: boolean;
  }) => Codec;
  Unpackr: new (options: { useRecords: boolean; mapsAsObjects: boolean }) => Pick<Codec, "unpack">;
};
const placement = {
  height: 24,
  frameWidth: 340,
  y: 0,
  x: 0,
  horizontal: "start",
  vertical: "start",
  frameHeight: 24,
  width: 240,
};
const payloads = {
  small: (i: number) => ({ self: `h${String(i)}`, value: i }),
  record: (i: number) => ({ placement: { ...placement, x: i }, self: `h${String(i)}` }),
  color: (i: number) => ({
    self: `h${String(i)}`,
    value: { token: "window", light: "", dark: "", isTheme: true, isAdaptive: false, opacity: 1 },
  }),
  sample: (i: number) => ({
    e: {
      x: i,
      y: 30,
      button: "left",
      clickCount: 1,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
      left: 400,
      top: 200,
      right: 480,
      bottom: 222,
    },
  }),
  strings50: (i: number) => ({
    values: Array.from({ length: 50 }, (_, j) => `Item number ${String(j + i)} — 世界`),
  }),
  refs200: (i: number) => ({
    children: Array.from({ length: 200 }, (_, j) => ({ __ref: ["Box", `h${String(j + i)}`] })),
  }),
};

export function runWireCodecs(
  msgpackr: Msgpackr,
  options: {
    n?: number;
    samples?: number;
    warmups?: number;
    warmupN?: number;
    version?: string;
  } = {},
) {
  const n = positiveInteger(options.n ?? 20_000, "n");
  const samples = positiveInteger(options.samples ?? 7, "samples");
  const warmups = positiveInteger(options.warmups ?? 2, "warmups");
  const warmupN = positiveInteger(options.warmupN ?? Math.min(2000, n), "warmupN");
  const te = new TextEncoder(),
    td = new TextDecoder();
  const rows = [];
  let sink = 0;
  for (const [shape, make] of Object.entries(payloads)) {
    const corpus = Array.from({ length: 8 }, (_, i) => make(i + 7));
    const json = corpus.map((value) => JSON.stringify(value));
    const modes = [
      {
        name: "json",
        encode: (value: unknown) => te.encode(JSON.stringify(value)),
        decode: (bytes: Uint8Array): unknown => JSON.parse(td.decode(bytes)),
        fresh:
          () =>
          (bytes: Uint8Array): unknown =>
            JSON.parse(td.decode(bytes)),
      },
      ...[false, true].map((useRecords) => {
        // Separate encoder/decoder, no shared structures or stream state. Each
        // message must be self-contained, including any record definitions.
        const encoder = new msgpackr.Packr({ useRecords, sequential: false, mapsAsObjects: true });
        const decoder = new msgpackr.Unpackr({ useRecords, mapsAsObjects: true });
        return {
          name: useRecords ? "msgpackRecordsIndependent" : "msgpackMaps",
          encode: (v: unknown) => encoder.pack(v),
          decode: (b: Uint8Array) => decoder.unpack(b),
          fresh: () => {
            const d = new msgpackr.Unpackr({ useRecords, mapsAsObjects: true });
            return (b: Uint8Array) => d.unpack(b);
          },
        };
      }),
    ].map((mode) => {
      // pack() can return a view into a reusable buffer; retain owned bytes.
      const bytes = corpus.map((value) => mode.encode(value).slice());
      for (let i = 0; i < corpus.length; i++) {
        if (JSON.stringify(mode.fresh()(requirePresent(bytes[i], "expected bytes[i]"))) !== json[i])
          throw new Error(`${shape}/${mode.name}: independent roundtrip failed`);
      }
      return { ...mode, bytes };
    });
    const tasks = modes.flatMap((mode) =>
      ["encode", "decode"].map((direction) => ({ mode, direction, raw: [] as number[] })),
    );
    for (let r = -warmups; r < samples; r++) {
      for (let offset = 0; offset < tasks.length; offset++) {
        const task = requirePresent(
          tasks[(offset + r + warmups) % tasks.length],
          "expected tasks[(offset + r + warmups) % tasks.length]",
        );
        const iterations = r < 0 ? warmupN : n;
        let last: unknown;
        const start = performance.now();
        if (task.direction === "encode") {
          for (let i = 0; i < iterations; i++) {
            const bytes = task.mode.encode(corpus[i % corpus.length]);
            sink += bytes.length;
            last = bytes;
          }
        } else {
          for (let i = 0; i < iterations; i++)
            last = task.mode.decode(
              requirePresent(
                task.mode.bytes[i % corpus.length],
                "expected task.mode.bytes[i % corpus.length]",
              ),
            );
        }
        const us = ((performance.now() - start) * 1000) / iterations;
        const decoded = task.direction === "encode" ? task.mode.fresh()(last as Uint8Array) : last;
        if (JSON.stringify(decoded) !== json[(iterations - 1) % corpus.length])
          throw new Error(`${shape}/${task.mode.name}/${task.direction}: result mismatch`);
        sink += JSON.stringify(decoded).length;
        if (r >= 0) task.raw.push(us);
      }
    }
    rows.push(
      ...tasks.map(({ mode, direction, raw }) => ({
        shape,
        codec: mode.name,
        direction,
        bytes: mode.bytes.map((b) => b.length),
        ...summarize(raw),
      })),
    );
  }
  return {
    environment: typeof navigator === "undefined" ? "Bun (not browser)" : navigator.userAgent,
    msgpackrVersion: options.version ?? "caller must record exact installed version",
    n,
    samples,
    warmups,
    warmupN,
    units: "microseconds per operation",
    sink,
    notes:
      "Page-side only: UTF-8 bytes→TextDecoder+JSON.parse versus unpack; value→JSON.stringify+TextEncoder versus pack. No WASM codec, memory copy, transport, binding conversion, or VM time. Eight payload variants per shape. Separate encoders/decoders; records carry definitions per message, no shared structures/sequential stream state. Fresh-decoder roundtrips checked before timing and final result after each sample. Encode/decode modes rotate within every sample. Output sizes include record definitions. Encoding includes identical byte-length consumption overhead.",
    rows,
  };
}
