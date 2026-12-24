import { UnsupportedJspiError, DebianImageUnavailableError } from "../../sdk/lib/linux.ts";

/** Why Debian could not start, when nix-wasm can stand in for it. */
export type BootFallbackReason = UnsupportedJspiError | DebianImageUnavailableError;

/** What to tell the user before offering nix-wasm. */
export function bootFallbackMessage(reason: BootFallbackReason): string {
  if (reason instanceof UnsupportedJspiError)
    return "This browser can’t run Debian. Use nix-wasm instead?";
  const why =
    reason.reason === "unpublished"
      ? "is not published yet"
      : reason.reason === "abi"
        ? "needs a newer version of Yore"
        : "can’t be downloaded";
  return `Debian ${why}. Use nix-wasm this time?`;
}

/**
 * Offer nix-wasm when Debian cannot start. A browser without JSPI never will,
 * so that switch is saved; an unavailable image is a passing state (not
 * published yet, offline), so that switch lasts for this session only and
 * the next one tries Debian again.
 */
export function createBootFallback(
  confirm: (reason: BootFallbackReason) => Promise<boolean>,
  save: (mode: "nommu", persist: boolean) => void,
) {
  let pending: Promise<boolean> | undefined;
  return async function withBootFallback<T>(
    action: () => Promise<T>,
    afterSwitch = action,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof UnsupportedJspiError || error instanceof DebianImageUnavailableError))
        throw error;
      pending ??= confirm(error)
        .then((ok) => {
          if (ok) save("nommu", error instanceof UnsupportedJspiError);
          return ok;
        })
        .finally(() => {
          pending = undefined;
        });
      if (!(await pending)) throw error;
      return afterSwitch();
    }
  };
}

export async function resetSelectedEngine(
  deleteHome: boolean | null,
  reset: (options: { deleteHome: boolean }) => Promise<void>,
  withBootFallback: ReturnType<typeof createBootFallback>,
  boot: () => Promise<void>,
) {
  if (deleteHome === null) return "cancelled";
  return withBootFallback(
    async () => {
      await reset({ deleteHome });
      return "reset";
    },
    async () => {
      await boot();
      return "switched";
    },
  );
}
