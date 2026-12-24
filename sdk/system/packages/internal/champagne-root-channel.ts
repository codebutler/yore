// The channel of the champagne-root package (champagne-root.ts): where Mac OS X
// 10.6.7 is published, and which version. The pointer, <base>/latest.json:
//   { "version": "1", "image": { "url", "bytes", "sha256" },
//     "seed": "<url>", "hints": "<url>" }
// image is the piece image; seed is the first-launch overlay (the warm font
// and LaunchServices caches a launch would otherwise spend a minute
// building); hints lists the pieces the bundled programs read, fetched
// several at a time before the first launch. URLs are relative to the
// pointer. Each piece is a zlib stream whose checksum the launcher checks as
// it inflates it; the image's sha256 identifies the published file.

import { isRecord } from "../../../std/record.ts";
import { pageOrigin } from "../../../platform/lifecycle.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { allowsImageOriginOverride } from "./linux-debian-channel.ts";

const PRODUCTION_ORIGIN = "https://yore.computer";

export interface ChampagneRoot {
  readonly version: string;
  /** The piece image. */
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  /** The first-launch overlay bundle. */
  readonly seed: string | null;
  /** The pieces to fetch before a first launch. */
  readonly hints: string | null;
  /** The origin-private directory the image's pieces are kept in: named
   *  after the image's sha256, so a version that changes only the seed or
   *  the hints keeps the pieces already fetched. */
  readonly cache: string;
}

/** Why the system can't be used right now. */
export type ChampagneRootUnavailableReason = "unpublished" | "unreachable";

export class ChampagneRootUnavailableError extends Error {
  readonly reason: ChampagneRootUnavailableReason;
  constructor(reason: ChampagneRootUnavailableReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Where the channel lives. `localStorage["yore.champagne.rootBase"]` points a
 * local dev server or a PR preview at another one (a same-origin fixture such
 * as `/test-fixtures/champagne-root/`); production always reads its own.
 */
export function champagneRootBase(): string {
  const override = allowsImageOriginOverride(pageOrigin())
    ? readLocalStorage("yore.champagne.rootBase")
    : null;
  if (override) return override.endsWith("/") ? override : override + "/";
  const origin = PRODUCTION_ORIGIN;
  return (origin === pageOrigin() ? "" : origin) + "/packages/champagne-root/";
}

function optionalUrl(value: unknown, base: URL): string | null {
  return typeof value === "string" && value ? new URL(value, base).href : null;
}

export async function resolveChampagneRoot(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<ChampagneRoot> {
  const base = new URL(champagneRootBase(), pageOrigin() || PRODUCTION_ORIGIN);
  const key = "yore.champagne.root.pointer." + base.href;
  let pointer: unknown;
  try {
    const response = await fetchImpl(new URL("latest.json", base).href, { cache: "no-store" });
    if (response.status === 404)
      throw new ChampagneRootUnavailableError("unpublished", "Mac OS X is not published yet");
    if (!response.ok) throw new Error("HTTP " + String(response.status));
    pointer = await response.json();
  } catch (error) {
    // A 404 means nothing is published; any other failure (offline, a server
    // error) falls back to the last good pointer, whose pieces may be cached.
    if (error instanceof ChampagneRootUnavailableError) throw error;
    const cached = readLocalStorage(key);
    if (!cached)
      throw new ChampagneRootUnavailableError(
        "unreachable",
        "Couldn't reach Mac OS X — " + (error instanceof Error ? error.message : String(error)),
      );
    pointer = JSON.parse(cached);
  }
  if (!isRecord(pointer)) throw new Error("Invalid Mac OS X pointer");
  const { version, image, seed, hints } = pointer;
  if (
    typeof version !== "string" ||
    !/^[\w.-]+$/.test(version) ||
    !isRecord(image) ||
    typeof image.url !== "string" ||
    typeof image.bytes !== "number" ||
    !Number.isSafeInteger(image.bytes) ||
    image.bytes <= 0 ||
    typeof image.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(image.sha256)
  )
    throw new Error("Invalid Mac OS X pointer");
  writeLocalStorage(key, JSON.stringify(pointer));
  return {
    version,
    url: new URL(image.url, base).href,
    bytes: image.bytes,
    sha256: image.sha256,
    seed: optionalUrl(seed, base),
    hints: optionalUrl(hints, base),
    cache: "champagne-root-" + image.sha256.slice(0, 16),
  };
}
