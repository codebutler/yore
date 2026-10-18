import { dlopen } from "bun:ffi";

// renamex_np(RENAME_EXCL) is the macOS equivalent of a rename that refuses
// an existing destination. A check with lstat followed by fs.rename has a
// replacement race, which is unacceptable for a profile activation path.
const RENAME_EXCL = 0x00000004;

export function promoteNewProfile(source: string, destination: string): void {
  if (process.platform !== "darwin")
    throw new Error("Native profile promotion requires macOS renamex_np");
  const library = dlopen("/usr/lib/libSystem.B.dylib", {
    renamex_np: { args: ["buffer", "buffer", "u32"], returns: "i32" },
  });
  try {
    const from = Buffer.from(`${source}\0`);
    const to = Buffer.from(`${destination}\0`);
    if (library.symbols.renamex_np(from, to, RENAME_EXCL) !== 0)
      throw new Error("Profile destination exists or could not be promoted");
  } finally {
    library.close();
  }
}
