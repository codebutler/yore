// What is wrong with a name the user typed for a file, in the user's words.
import { POSIX_NAME_MAX } from "./linux-posix.ts";

/** Why no disk can hold a file called `name`. Null: one can. */
export function nameFault(name: string): string | null {
  if (name.includes("/") || name.includes("\0")) return "A name can’t contain “/”.";
  if (!name.trim() || name === "." || name === "..") return "Choose another name.";
  if (new TextEncoder().encode(name).length > POSIX_NAME_MAX) return "This name is too long.";
  return null;
}
