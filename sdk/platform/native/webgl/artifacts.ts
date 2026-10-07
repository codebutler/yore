import pin from "../../../../vendor/angle/manifest.json";

declare const Bun: {
  file(path: string): { arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> };
  CryptoHasher: new (algorithm: "sha256") => {
    update(bytes: string | ArrayBuffer): { digest(encoding: "hex"): string };
  };
};

export const angleDigest = (bytes: string | ArrayBuffer): string =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** Runtime verifies local artifacts only. No tool execution or remote fallback. */
export async function verifyAngleArtifacts(cache: string): Promise<string> {
  if (
    !cache.startsWith("/") ||
    /^\/+$/u.test(cache) ||
    cache.includes("\0") ||
    cache.split("/").some((part) => part === ".." || part === ".")
  )
    throw new Error("ANGLE cache requires an absolute path without dot segments");
  cache = cache.replace(/\/+$/, "");
  const record = (await Bun.file(`${cache}/verified-manifest.json`).json()) as {
    schema?: number;
    sourceCommit?: string;
    pinSha256?: string;
    argsSha256?: string;
    libraries?: Record<string, string>;
  } | null;
  if (
    record?.schema !== 1 ||
    record.sourceCommit !== pin.commit ||
    record.pinSha256 !== angleDigest(JSON.stringify(pin)) ||
    record.argsSha256 !== pin.argsSha256
  )
    throw new Error("ANGLE artifact provenance differs from the current pinned build");
  for (const name of ["libEGL.dylib", "libGLESv2.dylib"]) {
    const expected = record.libraries?.[name];
    if (!/^[a-f0-9]{64}$/.test(expected ?? "")) throw new Error(`Missing ANGLE artifact: ${name}`);
    const bytes = await Bun.file(`${cache}/angle/out/YoreMetal/${name}`).arrayBuffer();
    if (angleDigest(bytes) !== expected) throw new Error(`Changed ANGLE artifact: ${name}`);
  }
  return `${cache}/angle/out/YoreMetal`;
}
