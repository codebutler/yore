// scripts/atlas/tiger/iso-files.ts
// A built edition disc's files read straight off its ISO bytes (through the
// `internal/` ISO parser, which is why this lives under scripts/): one file
// by its rooted path, or the TIGER files as the route worker gets them
// (apps/atlas/tiger-files.ts `tigerFilesOf`, the app's own mapping).

import { gunzipSync } from "node:zlib";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { tigerFilesOf, type TigerFiles } from "../../../apps/atlas/tiger-files.ts";
import type { JsonValue } from "../../../sdk/std/json-value.ts";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";

/** A reader of the disc's files by rooted path ("/meta.json"); throws on a missing one. */
export async function isoReader(iso: Uint8Array): Promise<(path: string) => Uint8Array> {
  const { root } = await parseIso(iso);
  return (path) => {
    let node: IsoNode = root;
    for (const part of path.split("/").filter(Boolean)) {
      const next = node.children?.find((c) => c.name === part);
      if (!next) throw new Error(`${path}: not on the disc`);
      node = next;
    }
    return iso.subarray(node.lba * 2048, node.lba * 2048 + node.size);
  };
}

/** The disc's meta.json, parsed. */
export function isoMeta(file: (path: string) => Uint8Array): JsonValue {
  return JSON.parse(gunzipSync(file("/meta.json")).toString()) as JsonValue;
}

/** A built disc's TIGER files as Blobs, either format, as the worker gets them. */
export async function tigerFilesFromIso(
  iso: Uint8Array,
  baseIso?: Uint8Array,
): Promise<TigerFiles> {
  const file = await isoReader(iso);
  const t = tigerMeta(isoMeta(file));
  if (!t) throw new Error("the disc has no TIGER routing data");
  const baseFile = baseIso ? await isoReader(baseIso) : null;
  return tigerFilesOf(
    t,
    (path) => new Blob([file(path).slice()]),
    baseFile ? (path) => new Blob([baseFile(path).slice()]) : undefined,
  );
}
