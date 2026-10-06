import type { Window } from "../../../gui/toolkit.ts";

/** Expected cancellation, distinct from a renderer or rollback failure. */
export class SheetOwnerRetired extends Error {
  constructor(readonly owner: Window) {
    super("Sheet owner retired during mount");
  }
}

export interface WindowPresentationRequest {
  readonly modal: boolean;
  readonly sheet: Window | null;
  readonly fillWorkingArea: boolean;
  dismiss(): void;
}

/** Host effects may retain a snapshot until the shared hide is accepted. */
export interface WindowPresentationPeer {
  appear(): void | Promise<void>;
  dismiss(hide: () => { current(): boolean; visible: boolean } | null): boolean | Promise<boolean>;
  setVisible?(visible: boolean): void;
  dispose(): void;
}
