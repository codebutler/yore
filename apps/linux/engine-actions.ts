import { UnsupportedJspiError, DebianImageUnavailableError } from "../../sdk/lib/linux.ts";

/** Why Debian could not start, when nix-wasm can stand in for it. */
export type BootFallbackReason = UnsupportedJspiError | DebianImageUnavailableError;

/** What to tell the user before offering nix-wasm. */
export function bootFallbackMessage(reason: BootFallbackReason): string {
  if (reason instanceof UnsupportedJspiError)
    return "This browser can't run the Debian engine (it needs WebAssembly JSPI: Chrome 137+, Firefox 153+, Safari 27+). Switch to nix-wasm?";
  const why =
    reason.reason === "unpublished"
      ? "it hasn't been published yet"
      : reason.reason === "abi"
        ? "the published image needs a newer Linux engine than this version of Yore has"
        : "it can't be downloaded and no copy is saved on this computer";
  return `The Debian system image isn't available right now: ${why}. Use nix-wasm until Yore restarts?`;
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
