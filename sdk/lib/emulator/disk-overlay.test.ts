import { describe, expect, test } from "bun:test";
import {
  applyDiskOverlay,
  applyDiskOverlayReadableStreamInPlace,
  applyDiskOverlayStreamInPlace,
  bootDiskImage,
  iterDiskOverlayStreamChunks,
  packDiskOverlay,
  packFromQemuDirties,
  packFromTinyEmuDirties,
  packFromV86State,
  splitDiskOverlayStream,
  TINYEMU_BLOCK_SIZE,
  unpackDiskOverlay,
  unpackToQemuDirties,
  unpackToV86State,
  V86_BLOCK_SIZE,
} from "./disk-overlay.ts";

describe("disk-overlay", () => {
  test("round-trips dirty blocks", () => {
    const a = new Uint8Array(V86_BLOCK_SIZE).fill(7);
    const b = new Uint8Array(V86_BLOCK_SIZE).fill(9);
    const packed = packDiskOverlay(
      [
        { index: 10, data: a },
        { index: 2, data: b },
      ],
      V86_BLOCK_SIZE,
    );
    const { blockSize, blocks } = unpackDiskOverlay(packed);
    expect(blockSize).toBe(V86_BLOCK_SIZE);
    expect(blocks.map((x) => x.index)).toEqual([2, 10]); // sorted
    expect([...blocks[0].data]).toEqual([...b]);
    expect([...blocks[1].data]).toEqual([...a]);
  });

  test("empty overlay packs and unpacks", () => {
    const packed = packDiskOverlay([], V86_BLOCK_SIZE);
    expect(unpackDiskOverlay(packed).blocks).toEqual([]);
  });

  test("rejects bad magic / truncated", () => {
    expect(() => unpackDiskOverlay(new Uint8Array(8))).toThrow(/truncated/);
    const bad = packDiskOverlay([], V86_BLOCK_SIZE);
    bad[0] = 0;
    expect(() => unpackDiskOverlay(bad)).toThrow(/magic/);
  });

  test("v86 state pack/unpack", () => {
    const d0 = new Uint8Array(V86_BLOCK_SIZE).fill(1);
    const d1 = new Uint8Array(V86_BLOCK_SIZE).fill(2);
    const state = [
      [
        [5, d0],
        [1, d1],
      ],
    ];
    const packed = packFromV86State(state);
    const restored = unpackToV86State(packed) as [Array<[number, Uint8Array]>];
    expect(restored[0].map(([i]) => i).sort((a, b) => a - b)).toEqual([1, 5]);
  });

  test("skips wrong-sized v86 entries", () => {
    const packed = packFromV86State([[[0, new Uint8Array(16)]]]);
    expect(unpackDiskOverlay(packed).blocks).toEqual([]);
  });

  test("qemu dirties pack/unpack at chunk size", () => {
    const bs = 4096;
    const d = new Uint8Array(bs).fill(3);
    const packed = packFromQemuDirties(new Map([[7, d]]), bs);
    const { blockSize, blocks } = unpackToQemuDirties(packed);
    expect(blockSize).toBe(bs);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].index).toBe(7);
    expect([...blocks[0].data]).toEqual([...d]);
  });

  test("tinyemu dirties + apply onto base", () => {
    const base = new Uint8Array(TINYEMU_BLOCK_SIZE * 4);
    const d = new Uint8Array(TINYEMU_BLOCK_SIZE).fill(0xab);
    const packed = packFromTinyEmuDirties([2], d, 1);
    const out = applyDiskOverlay(base, packed);
    expect([...out.subarray(2 * TINYEMU_BLOCK_SIZE, 3 * TINYEMU_BLOCK_SIZE)]).toEqual([...d]);
    expect(out[0]).toBe(0);
  });

  test("applies arbitrarily chunked readable CBHD streams in place", async () => {
    const blockSize = TINYEMU_BLOCK_SIZE;
    const first = new Uint8Array(blockSize).fill(0x31);
    const second = new Uint8Array(blockSize).fill(0x72);
    const packed = packDiskOverlay(
      [
        { index: 1, data: first },
        { index: 3, data: second },
      ],
      blockSize,
    );
    const chunks = [packed.slice(0, 7), packed.slice(7, 519), packed.slice(519)];
    const target = new Uint8Array(blockSize * 5);
    await applyDiskOverlayReadableStreamInPlace(
      target,
      new ReadableStream({
        pull(controller) {
          const chunk = chunks.shift();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
      }),
      blockSize,
    );
    expect(target[blockSize]).toBe(0x31);
    expect(target[3 * blockSize]).toBe(0x72);
    expect(target[0]).toBe(0);
  });
});

describe("bootDiskImage", () => {
  const BS = 4;
  const block = (v: number) => new Uint8Array(BS).fill(v);
  const base = new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
  // The vendored first-boot layer changes blocks 1 and 2.
  const layer = packDiskOverlay(
    [
      { index: 1, data: block(7) },
      { index: 2, data: block(8) },
    ],
    BS,
  );
  const prepared = applyDiskOverlay(base, layer);

  test("a machine with no overlay boots base + layer and carries the layer's blocks", () => {
    const r = bootDiskImage(base, null, layer);
    expect(r.source).toBe("layer");
    expect([...r.disk]).toEqual([...prepared]);
    expect(r.carry).toEqual([1, 2]);
    expect(r.blockSize).toBe(BS);
  });

  test("a machine with an overlay boots base + overlay, never the layer", () => {
    const own = packDiskOverlay(
      [
        { index: 0, data: block(9) },
        { index: 3, data: block(5) },
      ],
      BS,
    );
    const r = bootDiskImage(base, own, layer);
    expect(r.source).toBe("overlay");
    expect([...r.disk]).toEqual([...applyDiskOverlay(base, own)]);
    expect(r.carry).toEqual([0, 3]);
  });

  test("the first save holds the layer, so later boots do not need it", () => {
    const first = bootDiskImage(base, null, layer);
    // What the backend saves: every carried (marked-dirty) block of the disk.
    const saved = packDiskOverlay(
      first.carry.map((index) => ({ index, data: first.disk.slice(index * BS, index * BS + BS) })),
      BS,
    );
    expect([...bootDiskImage(base, saved, null).disk]).toEqual([...prepared]);
    expect([...bootDiskImage(base, saved, layer).disk]).toEqual([...prepared]);
  });

  test("after Reset Hard Disk (empty or absent overlay) the layer applies again", () => {
    expect(bootDiskImage(base, new Uint8Array(0), layer).source).toBe("layer");
    expect([...bootDiskImage(base, new Uint8Array(0), layer).disk]).toEqual([...prepared]);
    expect(bootDiskImage(base, null, layer).source).toBe("layer");
  });

  test("an unreadable overlay is ignored and the machine gets the layer", () => {
    expect(bootDiskImage(base, new Uint8Array([1, 2, 3]), layer).source).toBe("layer");
  });

  test("with no layer and no overlay the base boots as it is", () => {
    const r = bootDiskImage(base, null, null);
    expect(r.source).toBe("base");
    expect([...r.disk]).toEqual([...base]);
    expect(r.carry).toEqual([]);
  });

  test("iterDiskOverlayStreamChunks yields bounded frames lazily matching splitDiskOverlayStream", () => {
    const packed = packDiskOverlay(
      [
        { index: 0, data: new Uint8Array(16).fill(1) },
        { index: 2, data: new Uint8Array(16).fill(2) },
        { index: 5, data: new Uint8Array(16).fill(3) },
      ],
      16,
    );
    // Max 2 entries per chunk: 16-byte header + 2 * (4 + 16) = 56 bytes.
    const streamed = [...iterDiskOverlayStreamChunks(packed, 56)];
    const eager = splitDiskOverlayStream(packed, 56);
    expect(streamed.length).toBe(2);
    expect(streamed.map((c) => [...c])).toEqual(eager.map((c) => [...c]));
    // Replaying streamed chunks produces the exact same disk image.
    const target = new Uint8Array(16 * 6);
    for (const chunk of streamed) applyDiskOverlayStreamInPlace(target, chunk);
    expect(target.slice(0, 16)).toEqual(new Uint8Array(16).fill(1));
    expect(target.slice(32, 48)).toEqual(new Uint8Array(16).fill(2));
    expect(target.slice(80, 96)).toEqual(new Uint8Array(16).fill(3));
  });
});
