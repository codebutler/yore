import type { SkiaDesktopFrameReceipt } from "../../sdk/platform/renderer/skia-desktop-environment.ts";

export interface NativeDesktopFrameIdentity {
  readonly generation: bigint;
  readonly geometryRevision: bigint;
  readonly receipt: SkiaDesktopFrameReceipt;
}

export interface NativeDesktopFrameLayout {
  readonly width: number;
  readonly height: number;
  readonly rowBytes: number;
}

export interface NativeDesktopPendingFrame extends NativeDesktopFrameLayout {
  readonly generation: bigint;
  readonly geometryRevision: bigint;
  readonly receipt: SkiaDesktopFrameReceipt;
  readonly sequence: bigint;
  readonly pixels: Uint8Array;
}

export type NativeDesktopCaptureResult =
  | { readonly status: "captured"; readonly frame: NativeDesktopPendingFrame }
  | { readonly status: "redraw-latched" }
  | { readonly status: "stale" };

function sameIdentity(
  left: NativeDesktopFrameIdentity | null,
  right: NativeDesktopFrameIdentity,
): left is NativeDesktopFrameIdentity {
  return (
    left?.generation === right.generation &&
    left.geometryRevision === right.geometryRevision &&
    left.receipt === right.receipt
  );
}

interface CaptureToken {
  readonly identity: NativeDesktopFrameIdentity;
}

function checkedByteLength(layout: NativeDesktopFrameLayout): number {
  if (
    !Number.isSafeInteger(layout.width) ||
    layout.width <= 0 ||
    !Number.isSafeInteger(layout.height) ||
    layout.height <= 0 ||
    !Number.isSafeInteger(layout.rowBytes) ||
    layout.rowBytes < layout.width * 4
  )
    throw new Error("Native desktop frame layout is invalid");
  const byteLength = layout.rowBytes * layout.height;
  if (!Number.isSafeInteger(byteLength) || byteLength <= 0)
    throw new Error("Native desktop frame byte length overflowed");
  return byteLength;
}

/** One private immutable-copy admission point between Skia postDraw and the
 * existing addon. This object never calls the addon itself. */
export class NativeDesktopFramePublisher {
  readonly #maximumSnapshotBytes: number;
  #identity: NativeDesktopFrameIdentity | null = null;
  #pending: NativeDesktopPendingFrame | null = null;
  #redraw: NativeDesktopFrameIdentity | null = null;
  #capturing: CaptureToken | null = null;
  #nextSequence = 1n;
  #disposed = false;

  constructor(maximumSnapshotBytes: number) {
    if (!Number.isSafeInteger(maximumSnapshotBytes) || maximumSnapshotBytes <= 0)
      throw new Error("Native desktop snapshot cap must be a positive safe integer");
    this.#maximumSnapshotBytes = maximumSnapshotBytes;
  }

  bind(identity: NativeDesktopFrameIdentity): NativeDesktopPendingFrame | null {
    this.#assertLive();
    if (identity.generation <= 0n || identity.geometryRevision <= 0n || !identity.receipt.current())
      throw new Error("Native desktop frame binding is already stale");
    if (sameIdentity(this.#identity, identity)) return null;
    const discarded = this.#pending;
    this.#identity = Object.freeze({ ...identity });
    this.#pending = null;
    this.#redraw = null;
    this.#capturing = null;
    this.#nextSequence = 1n;
    return discarded;
  }

  requestRedraw(identity: NativeDesktopFrameIdentity): boolean {
    this.#assertLive();
    if (!sameIdentity(this.#identity, identity) || !identity.receipt.current()) return false;
    this.#redraw = this.#identity;
    return true;
  }

  captureDraw(
    identity: NativeDesktopFrameIdentity,
    layout: NativeDesktopFrameLayout,
    snapshot: () => Uint8Array,
  ): NativeDesktopCaptureResult {
    this.#assertLive();
    if (!sameIdentity(this.#identity, identity) || !identity.receipt.current())
      return { status: "stale" };
    if (this.#pending || this.#capturing) {
      this.#redraw = this.#identity;
      return { status: "redraw-latched" };
    }
    const byteLength = checkedByteLength(layout);
    if (byteLength > this.#maximumSnapshotBytes)
      throw new Error("Native desktop immutable snapshot cap exceeded");

    const captureToken = Object.freeze({ identity: this.#identity });
    this.#capturing = captureToken;
    let source: Uint8Array;
    try {
      source = snapshot();
    } finally {
      if (this.#capturing === captureToken) this.#capturing = null;
    }
    if (
      this.#isDisposed() ||
      !sameIdentity(this.#identity, identity) ||
      !identity.receipt.current()
    )
      return { status: "stale" };
    if (
      !(source instanceof Uint8Array) ||
      source.byteLength !== byteLength ||
      source.buffer instanceof SharedArrayBuffer
    )
      throw new Error("Native desktop snapshot source is not an exact private Uint8Array");
    const pixels = new Uint8Array(byteLength);
    pixels.set(source);
    const frame = Object.freeze({
      generation: identity.generation,
      geometryRevision: identity.geometryRevision,
      receipt: identity.receipt,
      sequence: this.#nextSequence++,
      width: layout.width,
      height: layout.height,
      rowBytes: layout.rowBytes,
      pixels,
    });
    if (
      this.#isDisposed() ||
      !sameIdentity(this.#identity, identity) ||
      !identity.receipt.current()
    )
      return { status: "stale" };
    this.#pending = frame;
    return { status: "captured", frame };
  }

  get pending(): NativeDesktopPendingFrame | null {
    return this.#pending;
  }

  confirmAccepted(frame: NativeDesktopPendingFrame): boolean {
    this.#assertLive();
    if (frame !== this.#pending) throw new Error("Native desktop frame acceptance is stale");
    this.#pending = null;
    return sameIdentity(this.#redraw, frame) && frame.receipt.current();
  }

  cancelGeneration(generation: bigint): NativeDesktopPendingFrame | null {
    this.#assertLive();
    const discarded = this.#pending?.generation === generation ? this.#pending : null;
    if (discarded) this.#pending = null;
    if (this.#redraw?.generation === generation) this.#redraw = null;
    if (this.#identity?.generation === generation) this.#identity = null;
    if (this.#capturing?.identity.generation === generation) this.#capturing = null;
    return discarded;
  }

  takeRedraw(identity: NativeDesktopFrameIdentity): boolean {
    this.#assertLive();
    if (!sameIdentity(this.#redraw, identity) || !sameIdentity(this.#identity, identity))
      return false;
    if (!identity.receipt.current()) {
      this.#redraw = null;
      return false;
    }
    this.#redraw = null;
    return true;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#identity = null;
    this.#pending = null;
    this.#redraw = null;
    this.#capturing = null;
  }

  // receipt.current() and snapshot() are reentrant host callbacks; read the
  // current state on each admission check rather than carrying a prior fact.
  #isDisposed(): boolean {
    return this.#disposed;
  }

  #assertLive(): void {
    if (this.#disposed) throw new Error("Native desktop frame publisher is disposed");
  }
}
