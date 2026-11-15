// sab-pump.ts — SAB-native wake for main-thread SAB-round servicers.
// DOM-free leaf (Atomics only; bun-testable).
//
// The guest worker posts a round by storing TURN_SERVICER into the turn word
// and (bridge-side) Atomics.notify-ing it. Historically the ONLY wake was a
// postMessage "go" — but Chromium defers a worker's outbound messages until
// the worker yields to its event loop or its V8 runs a GC, and a worker
// blocked mid-round in Atomics.wait does neither. Measured on #859: every
// message the worker scheduled during a round sat undelivered for 25–38s
// (until an incidental GC), freezing the single-threaded guest — and even
// healthy delivery costs ~23ms/round of event-loop latency.
//
// This pump watches the turn word itself with Atomics.waitAsync, so the
// servicer wakes on the guest's notify with no dependency on worker yield,
// GC, or message delivery. The postMessage go stays as a fallback (older
// engines without the bridge-side notify, or no waitAsync) — service() is
// turn-guarded, so double wakes are no-ops.
//
// ARMING IS OPT-IN BY THE PAGE DRIVER (`sabWake: true` on each servicer):
// a pending waitAsync waiter keeps a Node/bun process alive, so headless
// tests — which drive service() directly — must never arm one (an always-on
// pump hung `bun test` indefinitely). Owners release the last waiter by
// Atomics.notify-ing the turn word in their close()/closeAll().

interface WaitAsyncResult {
  async: boolean;
  value: Promise<string> | string;
}

const waitAsyncFn = (
  Atomics as unknown as {
    waitAsync?: (arr: Int32Array, idx: number, val: number) => WaitAsyncResult;
  }
).waitAsync;

/**
 * Arm a persistent wake loop on `ctrl[turnIdx]`: whenever its value leaves
 * `idleValue` (the "worker owns it" state), call `service()` and re-arm.
 * Stops when `isClosed()` reports true. No-op (returns false) when
 * Atomics.waitAsync is unavailable — callers keep their message-based wake.
 *
 * An ASYNC service (winsock's blocking RECV awaits mid-round while holding
 * the turn) is awaited before re-arming — re-arming mid-service would see
 * the still-held turn as "not-equal" and re-enter service on the same round.
 * Callers with an async service must ALSO guard service() against the
 * fallback go path re-entering it while a round is being served.
 */
export function armTurnPump(
  ctrl: Int32Array,
  turnIdx: number,
  idleValue: number,
  // Completion is adopted; only the literal false means another owner holds the turn.
  service: () => unknown,
  isClosed: () => boolean,
): boolean {
  if (!waitAsyncFn) {
    console.warn("[sab-pump] Atomics.waitAsync unavailable — postMessage wake only");
    return false;
  }
  let wakes = 0;
  const waitForRelease = (): void => {
    if (isClosed()) return;
    const heldValue = Atomics.load(ctrl, turnIdx);
    if (heldValue === idleValue) {
      arm();
      return;
    }
    const res = waitAsyncFn(ctrl, turnIdx, heldValue);
    const released = (): void => {
      if (!isClosed()) arm();
    };
    if (res.async) void (res.value as Promise<string>).then(released);
    else queueMicrotask(released);
  };
  const arm = (): void => {
    if (isClosed()) return;
    const res = waitAsyncFn(ctrl, turnIdx, idleValue);
    const wake = (): void => {
      if (isClosed()) return;
      wakes++;
      if (wakes <= 3 || wakes % 2000 === 0) console.log(`[sab-pump] wake #${String(wakes)}`);
      void Promise.resolve()
        .then(() => service()) // turn-guarded — spurious wakes no-op
        .catch((err: unknown) => {
          // This completion feeds the next turn decision. Preserve a host logger's
          // incidental return, receiver and call-time method lookup.
          const logger: { error(...args: unknown[]): unknown } = console;
          return logger.error("[sab-pump] service error", err);
        })
        .then((served) => {
          if (isClosed()) return;
          // The fallback postMessage path may have claimed an async round
          // first. Its guarded service() returns false while the turn remains
          // non-idle. Re-arming against idle in that state makes waitAsync
          // return "not-equal" synchronously forever, starving the tab. Park
          // on the held value until the current owner flips the round back.
          if (served === false && Atomics.load(ctrl, turnIdx) !== idleValue) {
            waitForRelease();
          } else {
            arm();
          }
        });
    };
    if (res.async) void (res.value as Promise<string>).then(wake);
    else queueMicrotask(wake); // "not-equal": a round is already pending
  };
  console.log("[sab-pump] armed");
  arm();
  return true;
}
