// What an attempt to join a room fails with while the computer is not on
// YoreNet, so that whoever can wait for it tells that from a real failure.
import { YoreError } from "../../../std/errors.ts";

const CODE = "not-online";

export const notOnline = (): YoreError =>
  new YoreError("network: not online — call ensureOnline() first", CODE);

export const isNotOnline = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === CODE;
