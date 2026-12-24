import { YoreError } from "../../sdk/std/errors.ts";

/** The platform roots Yore runs as. */
export type PlatformName = "macos-app" | "ios-app" | "linux-app" | "yoreos";

/** The roots that package one app as an OS application. */
export type StandalonePlatform = Exclude<PlatformName, "yoreos">;

/**
 * What a seam a platform does not provide is bound to. A platform never leaves
 * a seam unbound for a caller to fall back from (platform-layering rule 3): it
 * binds the seam to a function that calls this, so reaching it reports the
 * feature and the platform instead of doing something plausible.
 */
export function unavailable(feature: string, platform: PlatformName): never {
  const where =
    platform === "macos-app"
      ? "a standalone app"
      : platform === "ios-app"
        ? "the iOS app"
        : platform === "linux-app"
          ? "a standalone Linux app"
          : "YoreOS";
  throw new YoreError(`${feature} is not available in ${where}`, "ENOTSUP");
}
