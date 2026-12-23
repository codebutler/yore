import { statfs } from "node:fs/promises";
import { availableDiskBytes } from "../../sdk/platform/native/real-files.ts";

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
