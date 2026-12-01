import { isRecord } from "../../../std/record.ts";
import { pageOrigin } from "../../../platform/lifecycle.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

const PRODUCTION_ORIGIN = "https://yore.computer";
const KERNEL_ABI = 4;
export const bootVersionKey = "yore.linux.debian.bootVersion";
export const offlineVersionKey = "yore.linux.debian.offlineVersion";
export interface DebianImage {
  version: string;
  abi: number;
  url: string;
  bytes: number;
  sha256: string;
}
export function debianImageBase() {
  const origin = readLocalStorage("yore.linux.debianImageOrigin") || PRODUCTION_ORIGIN;
  return (origin === pageOrigin() ? "" : new URL(origin).origin) + "/packages/linux-debian/";
}
export async function resolveDebianImage(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<DebianImage> {
  const base = new URL(debianImageBase(), pageOrigin() || PRODUCTION_ORIGIN);
  const key = "yore.linux.debian.pointer." + base.origin;
  let pointer: unknown;
  try {
    const response = await fetchImpl(new URL("latest.json", base).href, { cache: "no-store" });
    if (response.status === 404) throw new Error("Not published yet");
    if (!response.ok) throw new Error("Debian channel HTTP " + String(response.status));
    pointer = await response.json();
  } catch (error) {
    const cached = readLocalStorage(key);
    if (!(error instanceof TypeError) || !cached) throw error;
    pointer = JSON.parse(cached);
  }
  if (!isRecord(pointer)) throw new Error("Invalid Debian image pointer");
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
    throw new Error("Invalid Debian image pointer");
  if (abi !== KERNEL_ABI)
    throw new Error(
      `Debian image needs engine ABI ${String(abi)}, this build has ${String(KERNEL_ABI)}`,
    );
  writeLocalStorage(key, JSON.stringify(pointer));
  return {
    version,
    abi,
    url: new URL(image.url, base).href,
    bytes: image.bytes,
    sha256: image.sha256,
  };
}
