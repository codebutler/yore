// The mouse held in place in one native window, for a canvas that reads how
// far it goes and not where it is (a guest's own pointer).
import type { SkiaPointerLockHost } from "../renderer/skia-renderer-core.ts";

export interface NativePointerLock extends SkiaPointerLockHost {
  /** Where the pointer was when it was taken; null while nothing holds it. */
  readonly held: { readonly x: number; readonly y: number } | null;
  /** Lets it go, whoever has it: true when it was held. */
  release(): boolean;
}

export function createNativePointerLock(options: {
  relativeMouse(on: boolean): void;
  /** Where the pointer is in the window. */
  position(): { readonly x: number; readonly y: number };
}): NativePointerLock {
  let owner: { id: number; changed: (locked: boolean) => void } | null = null;
  let held: NativePointerLock["held"] = null;
  const release = (): boolean => {
    const last = owner;
    if (!last) return false;
    owner = null;
    held = null;
    try {
      options.relativeMouse(false);
    } finally {
      last.changed(false);
    }
    return true;
  };
  return {
    get held() {
      return held;
    },
    release,
    request(id, changed) {
      if (owner?.id === id) {
        owner.changed = changed;
        changed(true);
        return;
      }
      release();
      try {
        options.relativeMouse(true);
      } catch {
        changed(false);
        return;
      }
      owner = { id, changed };
      held = options.position();
      changed(true);
    },
    exit(id) {
      if (owner?.id === id) release();
    },
  };
}
