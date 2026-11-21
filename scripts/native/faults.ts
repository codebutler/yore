import { faultFromError, errorFromRejection } from "../../sdk/platform/lifecycle.ts";
import type { FaultHost } from "../../shell/bsod.ts";

export function nativeFaultHost(restart: () => void): FaultHost {
  return {
    // Listening replaces Bun's own report, so print the fault too.
    onFault(fn) {
      const listener = (error: unknown) => {
        console.error("[native] uncaught exception:", error);
        fn(faultFromError(error));
      };
      process.on("uncaughtException", listener);
      return () => {
        process.off("uncaughtException", listener);
      };
    },
    onUnhandled(fn) {
      const listener = (reason: unknown) => {
        console.error("[native] unhandled rejection:", reason);
        fn(errorFromRejection(reason));
      };
      process.on("unhandledRejection", listener);
      return () => {
        process.off("unhandledRejection", listener);
      };
    },
    restart,
  };
}
