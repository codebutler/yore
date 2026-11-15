import type { SyncVfs } from "./sync-vfs.ts";

type Stat = NonNullable<ReturnType<SyncVfs["stat"]>>;
type Entry = ReturnType<SyncVfs["list"]>[number];
const decoder = new TextDecoder();

function isStat(value: unknown): value is Stat {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    (value.type === "file" || value.type === "dir") &&
    "size" in value &&
    typeof value.size === "number" &&
    (!("modifiedAt" in value) ||
      value.modifiedAt === undefined ||
      typeof value.modifiedAt === "number")
  );
}

function isEntry(value: unknown): value is Entry {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    (value.type === "file" || value.type === "dir") &&
    "name" in value &&
    typeof value.name === "string"
  );
}

/** Decode the JSON replies produced by the futex filesystem servicer. */
export function decodeVfsStat(bytes: Uint8Array): ReturnType<SyncVfs["stat"]> {
  const value: unknown = JSON.parse(decoder.decode(bytes));
  if (value === null || isStat(value)) return value;
  throw new TypeError("Invalid filesystem stat reply");
}

export function decodeVfsList(bytes: Uint8Array): ReturnType<SyncVfs["list"]> {
  const value: unknown = JSON.parse(decoder.decode(bytes));
  if (Array.isArray(value) && value.every(isEntry)) return value;
  throw new TypeError("Invalid filesystem directory reply");
}
