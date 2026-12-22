// Private frame exchange shared by native hosts and the desktop renderer.
// Hosts can implement acquisition without importing desktop composition.
import type { SkiaSurface as Surface } from "./skia-api.ts";
import type { OutputDamage } from "./output-damage.ts";
import type { SafeAreaInsets } from "../viewport.ts";

export interface SkiaDesktopGeometry {
  readonly surfacePixels: { readonly width: number; readonly height: number };
  readonly geometry: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    /** What of the presentation the host's chrome or the display's shape
     *  covers (iOS's status bar, home indicator, notch), in points; absent
     *  for none. The desktop draws under it and keeps its chrome out. */
    readonly safeArea?: SafeAreaInsets;
  };
}

export interface SkiaDesktopAcquiredFrame {
  readonly surface: Surface;
  /** 1 when `surface` still holds the frame this environment last presented
   *  on it, 0 (or absent) when it may not: just made, resized, lost. Only a
   *  host that can prove its contents survived reports 1. */
  readonly bufferAge?: 0 | 1;
  /** Show the frame. `damage` is what changed since the last presented
   *  frame, in device px; outside it the surface holds what was presented
   *  before. A host that cannot present partially presents in full. Not
   *  called when nothing changed (empty damage), except from `drawNow()`,
   *  which always presents `FULL_DAMAGE`. */
  present(damage: OutputDamage): void;
  release(): void;
}
