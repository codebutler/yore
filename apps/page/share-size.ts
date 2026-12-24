// A page that is too large to be shared: neither a file nor the others can take
// one of its size. Apart from the sharing itself, which Page loads only when a
// page is shared.

import { YoreError } from "../../sdk/std/errors.ts";

export const TOO_LARGE = "This page is too large to share.";

export const tooLarge = () => new YoreError(TOO_LARGE, "EFBIG");

export const isTooLarge = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "EFBIG";
