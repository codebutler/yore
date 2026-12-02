import type { RealFileAttributes } from "../real-files.ts";

/** Carries every Yore attribute of `from` onto `to` (a staged replacement). */
export async function copyYoreAttributes(
  attributes: RealFileAttributes,
  from: string,
  to: string,
): Promise<void> {
  for (const name of await attributes.list(from)) {
    const value = await attributes.get(from, name);
    if (value) await attributes.set(to, name, value);
  }
}
