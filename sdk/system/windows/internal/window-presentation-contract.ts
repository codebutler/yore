import type { Window } from "../../../gui/toolkit.ts";

export type {
  SheetMotion,
  TransientBackdropRect,
  WindowPresentationPeer,
  WindowPresentationRequest,
} from "../../../platform/renderer/transient-presentation-contract.ts";

/** Expected cancellation, distinct from a renderer or rollback failure. */
export class SheetOwnerRetired extends Error {
  constructor(readonly owner: Window) {
    super("Sheet owner retired during mount");
  }
}
