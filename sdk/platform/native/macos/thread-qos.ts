// A worker thread's scheduling class on macOS.
//
// A Bun worker thread starts in the default class (0x15), below the app's
// main thread (user-interactive, 0x21). On a busy machine that starved a
// worker whose answers a scrolling frame waits for: an SVG image took 5 ms
// of wall time there against 0.35 ms on the main thread (measured, load
// average 140). Work the user is watching for asks for user-initiated.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import { dlopen } from "bun:ffi";

const USER_INITIATED = 0x19;

/** Puts the calling thread in the user-initiated class: for a worker whose
 *  results are on screen as soon as they arrive. False where the host has
 *  no such call (not macOS) or refuses. */
export function userInitiatedThread(): boolean {
  if (process.platform !== "darwin") return false;
  try {
    const { symbols } = (
      dlopen as (
        path: string,
        symbols: Record<string, { args: string[]; returns: string }>,
      ) => { symbols: { pthread_set_qos_class_self_np(qos: number, priority: number): number } }
    )("/usr/lib/libSystem.B.dylib", {
      pthread_set_qos_class_self_np: { args: ["u32", "i32"], returns: "i32" },
    });
    return symbols.pthread_set_qos_class_self_np(USER_INITIATED, 0) === 0;
  } catch {
    return false;
  }
}
