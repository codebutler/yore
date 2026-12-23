// Finds the native host's WebRTC library (scripts/native/build-rtc.mjs) and
// checks it was built from this checkout's pins and shim. A missing or stale
// library leaves YoreNet unavailable on the native desktop, said by name in
// the log and by the network probe — never a silent fallback.
import { z } from "zod";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const shimSha = (repository: string) => {
  const hash = createHash("sha256");
  const crate = join(repository, "sdk/platform/native/yore-native");
  for (const name of [
    "Cargo.toml",
    "Cargo.lock",
    "src/lib.rs",
    "src/rtc.rs",
    "src/rtc_shown.cmake",
    "src/rtc_shown.cpp",
  ])
    hash.update(readFileSync(join(crate, name)));
  return hash.digest("hex");
};

/** The default place build-rtc.mjs writes the library. */
export const DEFAULT_RTC_LIBRARY = join(
  homedir(),
  "Library/Caches/Yore Native/rtc/lib/libyore-rtc.dylib",
);

/** The verified library path, or the reason there is none. */
export function nativeRtcLibrary(
  repository: string,
  path = process.env.YORE_RTC_LIBRARY ?? DEFAULT_RTC_LIBRARY,
): { readonly path: string } | { readonly unavailable: string } {
  if (!existsSync(path))
    return {
      unavailable: `no WebRTC library at ${path} (bun scripts/native/build-rtc.mjs --cache "<cache>" --fetch)`,
    };
  const provenancePath = join(dirname(path), "provenance.json");
  if (!existsSync(provenancePath)) return { unavailable: `no ${provenancePath}` };
  const provenance = z
    .looseObject({ sha256: z.string(), manifestSha256: z.string(), shimSha256: z.string() })
    .parse(JSON.parse(readFileSync(provenancePath, "utf8")));
  const stale =
    provenance.sha256 !== sha(path)
      ? "the library changed after it was built"
      : provenance.manifestSha256 !== sha(join(repository, "vendor/libdatachannel/manifest.json"))
        ? "vendor/libdatachannel/manifest.json changed"
        : provenance.shimSha256 !== shimSha(repository)
          ? "sdk/platform/native/yore-native changed (its rtc sources)"
          : null;
  return stale ? { unavailable: `${path} is stale: ${stale}; rebuild it` } : { path };
}
