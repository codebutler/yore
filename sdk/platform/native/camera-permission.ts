/** How long a person may take to answer the macOS camera prompt. TCC can
 * refuse to display it for the responsible app without completing the
 * request callback, so an undetermined state cannot wait forever. */
export const CAMERA_PERMISSION_TIMEOUT_MS = 120_000;
const POLL_MS = 50;

function named(message: string): Error {
  const name = /^(NotFoundError|NotAllowedError): /.exec(message)?.[1];
  const error = new Error(name ? message.slice(name.length + 2) : message);
  if (name) error.name = name;
  return error;
}

export { named as nativeCameraError };

interface PermissionClock {
  now(): number;
  wait(milliseconds: number): Promise<void>;
}

const realClock: PermissionClock = {
  now: () => performance.now(),
  wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

/** Wait for the native callback, with a deadline even if macOS silently
 * refuses to prompt. The caller owns and releases the camera handle. */
export async function waitForCameraPermission(
  readState: () => number,
  nativeFailure: () => string,
  timeoutMs = CAMERA_PERMISSION_TIMEOUT_MS,
  clock: PermissionClock = realClock,
  unanswered = "NotAllowedError: macOS did not deliver a camera permission answer; check the responsible app's camera entitlement",
): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new RangeError("Camera permission timeout must be positive");
  const started = clock.now();
  for (;;) {
    const state = readState();
    if (state === 1) return;
    if (state === -1) throw named("NotAllowedError: camera access was refused");
    if (state === -3)
      throw named(
        "NotAllowedError: macOS will not ask for the camera on behalf of the app that started this desktop",
      );
    if (state === -2) throw named(nativeFailure());
    if (state !== 0) throw new Error(`Unexpected camera permission state: ${String(state)}`);
    if (clock.now() - started >= timeoutMs)
      throw named(unanswered);
    await clock.wait(POLL_MS);
  }
}
