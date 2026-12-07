/**
 * Classify an external or extracted `File` into a typed VFS ingest record
 * using plugin folds and magic-byte sniffing.
 *
 * @wren-hidden
 */

import type { FileIcon } from "./internal/entries.ts";
import {
  pluginsFoldClaiming,
  loadPlugin,
  type IngestPlan,
} from "./internal/plugins.ts";
import { sniffMagic } from "./internal/magic.ts";
import { SNIFF_HEAD_BYTES } from "./internal/magic-contract.ts";

const KIND_ICONS: Partial<Record<string, string>> = {
  audio: "px-volume-1",
  video: "px-video",
  image: "px-image",
  doc: "px-file-text",
  archive: "px-archive",
};

function iconForKindMime(kind: string | null, mime: string): FileIcon {
  if (kind && KIND_ICONS[kind]) return { base: KIND_ICONS[kind] };
  if (mime === "application/pdf") return { base: "px-file-text" };
  return { base: "px-file" };
}

function stripExt(name: string) {
  if (!name) return "untitled";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return name;
  return name.slice(0, dot);
}

async function readMagicBytes(file: Blob, n = SNIFF_HEAD_BYTES) {
  try {
    const slice = file.slice(0, Math.min(n, file.size));
    const buf = await slice.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function readAsDataURL(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  const step = 3 * 8192;
  for (let offset = 0; offset < bytes.length; offset += step) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + step))));
    if (offset && offset % (step * 32) === 0)
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return `data:${blob.type || "application/octet-stream"};base64,${chunks.join("")}`;
}

const BRUSH_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

function makeBlob(file: Blob, mime: string) {
  return file.slice(0, file.size, mime);
}

async function tryPluginFold(file: File) {
  const name = file.name || "";
  const claimants = pluginsFoldClaiming(name);
  if (!claimants.length) return null;
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
  for (const p of claimants) {
    try {
      const mod = await loadPlugin(p);
      const plan = mod.foldIngest?.(name, bytes);
      await Promise.resolve();
      if (plan) return await plan;
    } catch (err) {
      console.warn("[external-drop] plugin fold failed:", p.id, name, err);
    }
  }
  return null;
}

export async function recordForFile(file: File): Promise<IngestPlan> {
  const folded = await tryPluginFold(file);
  if (folded) return folded;

  const sample = await readMagicBytes(file);
  const sniff = sample ? await sniffMagic(sample) : null;
  const mime = sniff?.mime || file.type || "application/octet-stream";
  const kind = sniff?.kind || null;
  const baseName = file.name || "untitled";
  const title = stripExt(baseName);

  if (mime === "image/svg+xml" || (kind === "doc" && mime.startsWith("text/"))) {
    const body = await file.text().catch(() => null);
    if (body != null) {
      return {
        nameHint: title,
        record: {
          type: "txt",
          ...(kind ? { kind } : {}),
          mime,
          creator: "text",
          body,
          origName: baseName,
        },
      };
    }
  }

  if (kind === "image" && BRUSH_MIMES.has(mime)) {
    const body = await readAsDataURL(file).catch(() => null);
    if (typeof body === "string" && body.startsWith("data:")) {
      return {
        nameHint: title,
        record: { type: "image", kind, mime, creator: "brush", body, origName: baseName },
      };
    }
  }

  if (kind === "audio") {
    return {
      nameHint: title,
      record: {
        type: "music",
        kind,
        mime,
        creator: "amp",
        blob: makeBlob(file, mime),
        size: file.size,
        title,
        origName: baseName,
      },
    };
  }

  if (kind === "video") {
    return {
      nameHint: title,
      record: {
        type: "movie",
        kind,
        mime,
        blob: makeBlob(file, mime),
        size: file.size,
        title,
        origName: baseName,
      },
    };
  }

  return {
    nameHint: title,
    record: {
      type: "file",
      ...(kind ? { kind } : {}),
      mime,
      blob: makeBlob(file, mime),
      size: file.size,
      origName: baseName,
      icon: iconForKindMime(kind, mime),
    },
  };
}
