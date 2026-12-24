import type { PackageStatus } from "./status.ts";
import { withinLimit } from "./ask-host.ts";
import { isRecord } from "../../../std/record.ts";
import { pageOrigin } from "../../../platform/lifecycle.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { KERNEL_ABI } from "../../../../vendor/unkernel/abi.ts";

const PRODUCTION_ORIGIN = "https://yore.computer";
export const bootVersionKey = "yore.linux.debian.bootVersion";
export const offlineVersionKey = "yore.linux.debian.offlineVersion";
export const pendingResetKey = "yore.linux.debian.pendingReset";
export interface DebianImage {
  version: string;
  abi: number;
  url: string;
  bytes: number;
  sha256: string;
}
/** Why the Debian image cannot be used right now. */
export type DebianImageUnavailableReason = "unpublished" | "unreachable" | "abi";

/**
 * The Debian system image can't be booted now: nothing is published yet, the
 * pointer can't be reached and no copy is cached, or it needs another engine
 * ABI than this build has. The Linux app offers nix-wasm for it, as it does
 * for a browser without JSPI.
 */
export class DebianImageUnavailableError extends Error {
  readonly reason: DebianImageUnavailableReason;
  constructor(reason: DebianImageUnavailableReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Whether a page at `origin` may read the image from another origin
 * (`localStorage["yore.linux.debianImageOrigin"]`): a local dev server or a
 * PR preview, never production.
 */
export function allowsImageOriginOverride(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.startsWith("pc-previews.")
  );
}

export function debianImageBase() {
  const override = allowsImageOriginOverride(pageOrigin())
    ? readLocalStorage("yore.linux.debianImageOrigin")
    : null;
  const origin = override || PRODUCTION_ORIGIN;
  return (origin === pageOrigin() ? "" : new URL(origin).origin) + "/packages/linux-debian/";
}
function parsePointer(pointer: unknown, base: URL): DebianImage | null {
  if (!isRecord(pointer)) return null;
  const { version, abi, image } = pointer;
  if (
    typeof version !== "string" ||
    !version ||
    typeof abi !== "number" ||
    !Number.isInteger(abi) ||
    !isRecord(image) ||
    typeof image.url !== "string" ||
    typeof image.bytes !== "number" ||
    !Number.isSafeInteger(image.bytes) ||
    image.bytes <= 0 ||
    typeof image.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(image.sha256)
  )
    return null;
  let url: string;
  try {
    url = new URL(image.url, base).href;
  } catch {
    return null;
  }
  return { version, abi, url, bytes: image.bytes, sha256: image.sha256 };
}

export async function resolveDebianImage(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = withinLimit(),
): Promise<DebianImage> {
  const base = new URL(debianImageBase(), pageOrigin() || PRODUCTION_ORIGIN);
  const key = "yore.linux.debian.pointer." + base.origin;
  let raw: unknown;
  let parsed: DebianImage | null = null;
  try {
    const response = await fetchImpl(new URL("latest.json", base).href, { cache: "no-store" });
    if (response.status === 404)
      throw new DebianImageUnavailableError("unpublished", "The Debian image is not published yet");
    if (!response.ok) throw new Error("Debian channel HTTP " + String(response.status));
    raw = await response.json();
    parsed = parsePointer(raw, base);
    if (!parsed) throw new Error("Invalid Debian image pointer");
  } catch (error) {
    // A 404 means nothing is published there; any other failure (offline,
    // a server error, a garbled pointer) falls back to the last good pointer.
    if (error instanceof DebianImageUnavailableError) throw error;
    const cached = readLocalStorage(key);
    if (cached) {
      try {
        raw = JSON.parse(cached);
        parsed = parsePointer(raw, base);
      } catch {
        parsed = null;
      }
    }
    if (!parsed)
      throw new DebianImageUnavailableError(
        "unreachable",
        "Couldn't reach the Debian image — " +
          (error instanceof Error ? error.message : String(error)),
      );
  }
  if (parsed.abi !== KERNEL_ABI)
    throw new DebianImageUnavailableError(
      "abi",
      `Debian image needs engine ABI ${String(parsed.abi)}, this build has ${String(KERNEL_ABI)}`,
    );
  writeLocalStorage(key, JSON.stringify(raw));
  return parsed;
}

export async function debianStatus(version?: number | string): Promise<PackageStatus> {
  const offline = readLocalStorage(offlineVersionKey),
    boot = readLocalStorage(bootVersionKey);
  if (offline)
    return { state: offline === version ? "current" : "stale", rec: { pkgVersion: offline } };
  const { hasDebianImagePieces } =
    await import("../../../platform/vendors/unkernel/image-cache.ts");
  const partial = boot || (await hasDebianImagePieces());
  return { state: partial ? "partial" : "missing", rec: null };
}
