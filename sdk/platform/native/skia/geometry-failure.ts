// The native host reports a failed call only as `ys_error()` text, so frame
// acquisition and presentation recognise a resize that raced them by message.
// These must match the `require(…, "<message>")` failures in
// `yore-native/src/skia/metal.rs` word for word: geometry-failure.test.ts reads
// that source and fails when they drift, because a reworded message would make
// every resize race fatal again.

/** `ys_frame_acquire` failures meaning the window's geometry moved under it. */
export const ACQUIRE_GEOMETRY_FAILURES: readonly string[] = Object.freeze([
  "stale geometry",
  "drawable geometry mismatch",
]);

/** The `ys_frame_present` failure meaning the frame's geometry is out of date. */
export const PRESENT_GEOMETRY_FAILURE = "stale frame identity";

/** Whether a failed `ys_frame_acquire` was a geometry race rather than a GPU fault. */
export function isAcquireGeometryFailure(error: unknown): error is Error {
  return error instanceof Error && ACQUIRE_GEOMETRY_FAILURES.includes(error.message);
}

/** Whether a failed `ys_frame_present` named a stale frame (the caller confirms the revision moved). */
export function isPresentGeometryFailure(error: unknown): error is Error {
  return error instanceof Error && error.message === PRESENT_GEOMETRY_FAILURE;
}
