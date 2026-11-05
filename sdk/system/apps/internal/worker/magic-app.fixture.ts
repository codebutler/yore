import { sniffMagic } from "../../../files/internal/magic.ts";
import { magicWorkers } from "../../../files/internal/magic-worker-factory.ts";
import type { SniffResult } from "../../../files/internal/magic-contract.ts";

export function create() {
  const bytes = new TextEncoder().encode("A file sniffed inside an app worker.\n");
  let accepted: Promise<SniffResult | null>[] = [];
  return {
    show() {},
    hide() {},
    isVisible: () => false,
    // The app realm owns drain/retirement even when the app has no hook work.
    onQuit() {},
    queueSniffs() {
      accepted = Array.from({ length: 70 }, () => sniffMagic(bytes));
    },
    results: () => Promise.all(accepted),
    magicBound: () => magicWorkers.bound(),
    originalBytes: () => new TextDecoder().decode(bytes),
  };
}
