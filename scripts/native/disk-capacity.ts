import { statfs } from "node:fs/promises";

export function availableDiskBytes(stats: {
  readonly bavail: bigint;
  readonly bsize: bigint;
}): number {
  const bytes = stats.bavail * stats.bsize;
  if (bytes < 0n) throw new Error("Invalid filesystem capacity");
  return Number(bytes > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : bytes);
}

/** Space available to this process on the filesystem holding the profile. */
export async function nativeDiskCapacity(
  profile: string,
  read: typeof statfs = statfs,
): Promise<{ readonly kind: "disk"; readonly available: number }> {
  const stats = await read(profile, { bigint: true });
  return {
    kind: "disk",
    available: availableDiskBytes(stats),
  };
}
