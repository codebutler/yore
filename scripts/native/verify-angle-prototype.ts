import pin from "../../sdk/platform/native/webgl/manifest.json";

/** Explicit prototype inputs only; no discovery, downloads, or fallback. */
export async function verifyAnglePrototype(directory: string): Promise<void> {
  for (const [name, expected] of Object.entries(pin.libraries)) {
    const bytes = await Bun.file(`${directory}/${name}`).arrayBuffer();
    const actual = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    if (actual !== expected) throw new Error(`Unverified ANGLE prototype library: ${name}`);
  }
}
