import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
import { mimeForName } from "../../files/internal/mime.ts";

/** HTML accept tokens are selection hints; unknown tokens impose no restriction. */
export function acceptsFile(accept: string | undefined, name: string, mime?: string): boolean {
  const tokens = (accept || "")
    .toLowerCase()
    .split(",")
    .map((value) => value.trim())
    .filter((value) => /^\.[^/\s]+$/.test(value) || /^[\w.+-]+\/(?:[\w.+-]+|\*)$/.test(value));
  if (!tokens.length) return true;
  const type = checkedInvariant(
    (mime || mimeForName(name)).toLowerCase().split(";", 1)[0],
    'required (mime || mimeForName(name)).toLowerCase().split(";", 1)[0]',
  );
  return tokens.some((token) =>
    token.startsWith(".")
      ? name.toLowerCase().endsWith(token)
      : token.endsWith("/*")
        ? type.startsWith(token.slice(0, -1))
        : type === token,
  );
}
