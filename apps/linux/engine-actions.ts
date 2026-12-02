import { UnsupportedJspiError } from "../../sdk/lib/linux.ts";

export function createBootFallback(confirm: () => Promise<boolean>, save: (mode: "nommu") => void) {
  let pending: Promise<boolean> | undefined;
  return async function withBootFallback<T>(
    action: () => Promise<T>,
    afterSwitch = action,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof UnsupportedJspiError)) throw error;
      pending ??= confirm()
        .then((ok) => {
          if (ok) save("nommu");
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
