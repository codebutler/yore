// classic-mac VFS plugin — heavy half (the cheap claims/foldClaims
// matchers live in sdk/system/files/internal/plugins.ts's manifest table). Phase 1 of
// docs/classic-mac-vfs-plugin-plan.md:
//
//   foldIngest  — a dropped/extracted MacBinary `.bin` becomes ONE record
//                 with xattrs: macType/macCreator/finderFlags + the
//                 resource fork at forks.rsrc. No sibling files, ever.
//   inspect     — type/creator metadata + description for folded records,
//                 raw `.bin` containers on any mount, StuffIt/BinHex
//                 archives (identify only), and raw HFS disk images.
//
// Icons (resource-fork ICN#/icl8 decode) are phase 2; the Executor
// engine bridge is phase 3. This module stays DOM-free and VFS-free —
// readers are injected (`io`) — so it imports cleanly under `bun test`.

import type { FileEntry } from "../../entries.ts";
import type { Inspection, IngestPlan } from "../../plugins.ts";
import { parseMacBinary } from "./macbinary.ts";
import { resolveMacIcon } from "./mac-icons.ts";

// Finder flag bits (subset we surface).
const FLAG_INVISIBLE = 0x4000;
const FLAG_CUSTOM_ICON = 0x0400;

// Human kind strings for common type codes; anything else renders as
// the raw four-char code.
const KIND_BY_TYPE: Partial<Record<string, string>> = {
  APPL: "application",
  TEXT: "text document",
  PICT: "picture",
  ttro: "read-only document",
  cdev: "control panel",
  INIT: "system extension",
  FFIL: "font suitcase",
  "PRE ": "preferences",
};

function kindFor(type: string): string {
  return KIND_BY_TYPE[type] || `“${type}” document`;
}

function describeMac(type: string, creator: string): string {
  return `Classic Mac ${kindFor(type)} (${type}/${creator})`;
}

interface InspectIo {
  readBlob(path: string): Promise<Blob | null>;
  readFork(path: string, name: string): Promise<Blob | null>;
  readHead(path: string, n?: number): Promise<Uint8Array | null>;
}

// Minimal structural view of a VFS entry — typed at the seam instead of
// importing VFS types (gui-apps.md's structural-interface posture).
interface VfsEntryish {
  path?: string | null;
  name?: string;
  origName?: string;
  size?: number;
  macType?: string;
  macCreator?: string;
  finderFlags?: number;
  forks?: Record<string, Blob | undefined>;
  forkLengths?: Record<string, number | undefined>;
}

function entryName(entry: VfsEntryish): string {
  return (entry.origName || entry.name || "").toLowerCase();
}

function flagFields(flags: number | undefined, fields: Record<string, string>): void {
  if (!flags) return;
  if (flags & FLAG_INVISIBLE) fields["Invisible"] = "Yes";
  if (flags & FLAG_CUSTOM_ICON) fields["Custom Icon"] = "Yes";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${String(n)} ${n === 1 ? "byte" : "bytes"}`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// HFS volume signature check for raw disk images: the Master Directory
// Block at offset 1024 starts "BD" (HFS) or "H+" (HFS+). Anything else
// (DiskCopy 4.2 with header, DMG, random .img) returns null so the
// libmagic fallback gets its shot.
function isHfsImage(head: Uint8Array | null): boolean {
  if (!head || head.length < 1026) return false;
  const a = head[1024];
  const b = head[1025];
  return (a === 0x42 && b === 0x44) || (a === 0x48 && b === 0x2b);
}

// The file's REAL icon, decoded from its resource fork: the custom icon
// family (id −16455) when flagged, or an application's BNDL icon.
// Returns a { fileImg } glyph spec, or null (caller falls back to a
// class glyph). Bounded work — see icon-encode.ts's header; the encode
// helper resolves null under bun (no OffscreenCanvas), keeping this
// module headless-importable.
async function forkIconGlyph(
  fork: Uint8Array | null,
  opts: { finderFlags?: number; macType?: string },
): Promise<{ fileImg: string } | null> {
  if (!fork || !fork.length) return null;
  const decoded = resolveMacIcon(fork, {
    hasCustomIcon: !!((opts.finderFlags ?? 0) & FLAG_CUSTOM_ICON),
    isApp: opts.macType === "APPL",
  });
  if (!decoded) return null;
  const { rgbaToDataUrl } = await import("../icon-encode.ts");
  const url = await rgbaToDataUrl(decoded.rgba, decoded.size, decoded.size);
  return url ? { fileImg: url } : null;
}

/** Provider hook for type-detect.js's chain. */
export async function inspect(entry: VfsEntryish, io: InspectIo): Promise<Inspection | null> {
  // 1. A folded record — metadata is already on the record; no I/O.
  if (typeof entry.macType === "string" && typeof entry.macCreator === "string") {
    const fields: Record<string, string> = {
      Type: entry.macType,
      Creator: entry.macCreator,
      Kind: kindFor(entry.macType),
    };
    const rsrc = entry.forks?.rsrc;
    if (rsrc && typeof rsrc.size === "number") {
      fields["Resource Fork"] = formatBytes(rsrc.size);
    } else if (typeof entry.forkLengths?.rsrc === "number" && entry.forkLengths.rsrc > 0) {
      // A file on a Mac in Neighbors: its resource fork measured, not read.
      fields["Resource Fork"] = formatBytes(entry.forkLengths.rsrc);
    }
    flagFields(entry.finderFlags, fields);
    let icon: Inspection["icon"] = entry.macType === "APPL" ? "px-apple" : null;
    if (rsrc instanceof Blob && rsrc.size) {
      const forkBytes = new Uint8Array(await rsrc.arrayBuffer());
      icon = (await forkIconGlyph(forkBytes, entry)) ?? icon;
    }
    // A Mac text file is text: previewed as such.
    const text = entry.macType === "TEXT" || entry.macType === "ttro";
    return {
      mime: text ? "text/plain" : "application/octet-stream",
      description: describeMac(entry.macType, entry.macCreator),
      icon,
      openWith: "executor",
      section: {
        title: "Classic Mac",
        fields,
        covers: ["macType", "macCreator", "finderFlags", "forkLengths"],
      },
    };
  }

  const name = entryName(entry);
  if (!entry.path) return null;

  // 2. A raw MacBinary container (e.g. on a read-only mount where ingest
  //    folding never ran).
  if (name.endsWith(".bin")) {
    const blob = await io.readBlob(entry.path);
    if (!blob) return null;
    const head = new Uint8Array(await blob.slice(0, 128).arrayBuffer());
    const header = parseMacBinary(head, blob.size);
    if (!header) return null; // not MacBinary — libmagic's turn
    const fields: Record<string, string> = {
      Type: header.type,
      Creator: header.creator,
      Kind: kindFor(header.type),
      "Data Fork": formatBytes(header.dataLength),
      "Resource Fork": formatBytes(header.rsrcLength),
    };
    flagFields(header.finderFlags, fields);
    let binIcon: Inspection["icon"] = header.type === "APPL" ? "px-apple" : null;
    if (header.rsrcLength > 0) {
      const forkBlob = blob.slice(header.rsrcOffset, header.rsrcOffset + header.rsrcLength);
      const forkBytes = new Uint8Array(await forkBlob.arrayBuffer());
      binIcon =
        (await forkIconGlyph(forkBytes, {
          finderFlags: header.finderFlags,
          macType: header.type,
        })) ?? binIcon;
    }
    return {
      mime: "application/x-macbinary",
      description: `MacBinary — ${describeMac(header.type, header.creator)}`,
      icon: binIcon,
      openWith: "executor",
      section: { title: "Classic Mac", fields },
    };
  }

  // 3. StuffIt / BinHex — identify + describe. StuffIt opens in Archiver
  //    (which decodes it directly, preserving resource forks); BinHex is
  //    still an unpack-in-guest job.
  if (name.endsWith(".sit")) {
    return {
      mime: "application/x-stuffit",
      kind: "archive",
      description: "StuffIt archive — open in Archiver to extract (resource forks preserved)",
    };
  }
  if (name.endsWith(".hqx")) {
    return {
      mime: "application/mac-binhex40",
      kind: "archive",
      description: "BinHex-encoded classic Mac file — decode inside Executor",
    };
  }

  // 4. Raw HFS disk images (.img/.dsk/.hfv) — verify the volume
  //    signature before claiming.
  if (/\.(img|dsk|hfv)$/.test(name)) {
    const head = await io.readHead(entry.path, 1536);
    if (!isHfsImage(head)) return null;
    return {
      mime: "application/x-hfs-disk-image",
      description: "Classic Mac disk image — mounts as a volume inside Executor",
      icon: "px-save",
      openWith: "executor",
    };
  }

  return null;
}

// Mac filenames may contain "/" (legal on HFS, path separator here) —
// swap it out so the record name can't split into path segments.
function safeName(name: string): string {
  const cleaned = name.replace(/\//g, "-").trim();
  return cleaned || "Untitled";
}

/**
 * Ingest hook: fold a MacBinary container into one record-with-xattrs.
 * Returns null (decline) unless the bytes really are MacBinary — the
 * caller then writes the file through its normal classify path.
 */
export function foldIngest(_name: string, bytes: Uint8Array<ArrayBuffer>): IngestPlan | null {
  const header = parseMacBinary(bytes, bytes.length);
  if (!header) return null;
  const data = bytes.subarray(header.dataOffset, header.dataOffset + header.dataLength);
  const rsrc = bytes.subarray(header.rsrcOffset, header.rsrcOffset + header.rsrcLength);
  const record: FileEntry = {
    type: "file",
    mime: "application/octet-stream",
    blob: new Blob([data]),
    size: header.dataLength,
    // The record IS the Mac file now (not the .bin container), so its
    // imported-filename is the Mac name from the header.
    origName: safeName(header.name),
    creator: "executor",
    macType: header.type,
    macCreator: header.creator,
    finderFlags: header.finderFlags,
  };
  if (header.rsrcLength > 0) record.forks = { rsrc: new Blob([rsrc]) };
  if (header.type === "APPL") record.icon = { base: "px-apple" };
  return { nameHint: safeName(header.name), record };
}
