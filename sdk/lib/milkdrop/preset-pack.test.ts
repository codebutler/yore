import { test, expect } from "bun:test";
import { decodePresetPack, encodePresetPack, type PackEntry } from "./preset-pack.ts";

const enc = new TextEncoder();
const entries: PackEntry[] = [
  {
    path: "Fractal/B Preset.milk",
    kind: "preset",
    bytes: enc.encode("MILKDROP_PRESET_VERSION=201\nB"),
  },
  {
    path: "A Preset.milk",
    kind: "preset",
    bytes: enc.encode("MILKDROP_PRESET_VERSION=201\nA ünï"),
  },
  { path: "textures/clouds.jpg", kind: "texture", bytes: new Uint8Array([1, 2, 3, 255]) },
];

test("round trip: names, folders, text and texture bytes", () => {
  const pack = decodePresetPack(encodePresetPack(entries));
  expect(pack.presets).toEqual([
    { name: "A Preset", folder: "" },
    { name: "B Preset", folder: "Fractal" },
  ]);
  expect(pack.presetText(0)).toBe("MILKDROP_PRESET_VERSION=201\nA ünï");
  expect(pack.presetText(1)).toBe("MILKDROP_PRESET_VERSION=201\nB");
  expect(pack.textures).toHaveLength(1);
  expect(pack.textures[0]!.path).toBe("textures/clouds.jpg");
  expect([...pack.textures[0]!.bytes]).toEqual([1, 2, 3, 255]);
});

test("presets are sorted by path whatever the input order", () => {
  const pack = decodePresetPack(encodePresetPack([...entries].reverse()));
  expect(pack.presets.map((p) => p.name)).toEqual(["A Preset", "B Preset"]);
});

test("presetText rejects an out-of-range index", () => {
  const pack = decodePresetPack(encodePresetPack(entries));
  expect(() => pack.presetText(2)).toThrow();
  expect(() => pack.presetText(-1)).toThrow();
});

test("bad magic throws", () => {
  const bytes = encodePresetPack(entries);
  bytes[0] = 0x58;
  expect(() => decodePresetPack(bytes)).toThrow("not a preset pack");
  expect(() => decodePresetPack(new Uint8Array(3))).toThrow("not a preset pack");
});

test("unknown version throws", () => {
  const bytes = encodePresetPack(entries);
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(4, 2, true);
  expect(() => decodePresetPack(bytes)).toThrow(/version/);
});

test("index past end throws", () => {
  const bytes = encodePresetPack(entries);
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(8, bytes.length, true);
  expect(() => decodePresetPack(bytes)).toThrow();
  // payload truncated: an entry now reaches past the end
  const cut = encodePresetPack(entries).slice(0, -2);
  expect(() => decodePresetPack(cut)).toThrow();
});
