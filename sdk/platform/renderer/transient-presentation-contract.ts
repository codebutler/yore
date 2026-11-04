// The closed contract between the shared modal/sheet policy
// (sdk/system/windows/internal/transient-window-presentation.ts) and each
// host's realization of it. Values only: no native node crosses.

import type { Window } from "../../gui/toolkit.ts";
import type { WindowEffectRect } from "./window-effects-contract.ts";

/** What the shared policy asks a host to realize for one modal or sheet. */
export interface WindowPresentationRequest {
  readonly modal: boolean;
  readonly sheet: Window | null;
  /** Whether the user wants a sheet to genie in and out (Appearance ▸
   * Effects), asked as each animation starts: the setting may change while a
   * sheet is open. A host that cannot play it slides instead. */
  genie(): boolean;
  /** Whether the transient shows on the desktop now: its frame visible, not
   * closed, minimized or on another desktop. Read from the window system's
   * frame state, so a window leaving through this presentation shows until
   * its departure ends, whatever its own `isClosed()`/`isVisible()` say (a
   * Form is closed from `close()` on). An animation only plays while true. */
  visible(): boolean;
  /** A press on the backdrop. */
  dismiss(): void;
}

/** Where the backdrop goes and the z slot it takes: the screen below a modal,
 * the parent's content below its sheet. Decided by the shared policy. */
export interface TransientBackdropRect extends WindowEffectRect {
  readonly zIndex: number;
}

/**
 * One move of a sheet and its parent: arriving (the parent slides to make
 * room) or leaving (it slides back). The shared policy decides where both
 * windows and the backdrop are at each point of the move; a host only says
 * when, by stepping it from its own animation clock or by playing the plain
 * slide.
 */
export interface SheetMotion {
  /** Place the parent, the sheet and the backdrop `progress` (0 to 1, linear)
   * of the way through this move. The policy applies the easing. */
  step(progress: number): void;
  /** The sheet's rect now, hanging from its parent's titlebar. */
  sheetRect(): WindowEffectRect;
  /** Where the sheet joins the parent's titlebar now: a genie's neck. */
  neck(): WindowEffectRect;
  /** Play the move as the shared slide; settles when it ends. */
  slide(): Promise<void>;
}

/** A host's realization of one transient: its backdrop and its animation. It
 * decides no geometry, z, keys, focus or input routing. Host effects may
 * retain a snapshot until the shared hide is accepted. */
export interface WindowPresentationPeer {
  /** Show the backdrop at the shared rect. Called again whenever it moves. */
  backdrop(rect: TransientBackdropRect): void;
  /** Animate the arrival. A sheet's motion is given; a modal's is null. */
  appear(motion: SheetMotion | null): void | Promise<void>;
  /** Animate the departure, calling `hide` when the window should leave. */
  dismiss(
    hide: () => { current(): boolean; visible: boolean } | null,
    motion: SheetMotion | null,
  ): boolean | Promise<boolean>;
  /** A native host blocks activation of a still-painted sheet while it leaves.
   * Optional because Skia has no native controls: shared input routing refuses
   * its departing pointer targets, and the input lead already moves away. */
  setInputBlocked?(blocked: boolean): void;
  setVisible?(visible: boolean): void;
  dispose(): void;
}
