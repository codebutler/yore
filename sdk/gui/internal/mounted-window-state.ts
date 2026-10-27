import type {
  PreparedWindowFrameProjection,
  WindowFrameProjectionInput,
  WindowFrameProjectionState,
} from "../../platform/renderer/window-frame-contract.ts";

export interface MountedWindowStateHooks {
  readonly id: WindowFrameProjectionInput["id"];
  current(): boolean;
  issueRevision(): number;
  acceptedProjectionRevision(): number;
  prepare(input: WindowFrameProjectionInput): PreparedWindowFrameProjection;
  /** Private accepted-state install. Must not notify reactive/public observers. */
  commitAccepted(state: Readonly<WindowFrameProjectionState>, revision: number): void;
  /** Restore private authority after a prepublication realization failure. */
  rollbackAccepted(state: Readonly<WindowFrameProjectionState> | null, revision: number): void;
  /** Notify semantic observers after semantic and renderer commits agree. */
  publishAccepted(state: Readonly<WindowFrameProjectionState>, revision: number): void;
  /** Temporarily cancel unavailable descendant input without retiring controllers. */
  suspend(input: {
    readonly state: Readonly<WindowFrameProjectionState>;
    readonly revision: number;
    readonly current: () => boolean;
  }): void;
  /** Fatal mechanical incoherence only. */
  retire(error: unknown): void;
}

const freezeState = (state: WindowFrameProjectionState): Readonly<WindowFrameProjectionState> =>
  Object.freeze({ ...state });

export interface MountedWindowStateTransition {
  readonly state: Readonly<WindowFrameProjectionState>;
  readonly revision: number;
  current(): boolean;
}

/** One mounted Window's accepted state and prepared realization ordering. */
export class MountedWindowStateController {
  readonly #hooks: MountedWindowStateHooks;
  #accepted: Readonly<WindowFrameProjectionState> | null = null;
  #acceptedRevision: number;

  constructor(hooks: MountedWindowStateHooks) {
    this.#hooks = hooks;
    this.#acceptedRevision = hooks.acceptedProjectionRevision();
  }

  get accepted(): Readonly<WindowFrameProjectionState> | null {
    return this.#accepted;
  }

  get acceptedRevision(): number {
    return this.#acceptedRevision;
  }

  admit(initial: WindowFrameProjectionState): MountedWindowStateTransition {
    if (this.#accepted) throw new Error("Window state is already admitted");
    return this.#project(freezeState(initial));
  }

  revise(
    patch: Partial<WindowFrameProjectionState>,
    /** Internal callback only: must not invoke user code and must not throw.
     * Runs after both authorities commit and before public publication. */
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition {
    if (!this.#accepted) throw new Error("Window state is not admitted");
    const accepted = this.#accepted;
    return this.#project(
      freezeState({
        visible: patch.visible ?? accepted.visible,
        minimized: patch.minimized ?? accepted.minimized,
        active: patch.active ?? accepted.active,
        closed: patch.closed ?? accepted.closed,
        collapsed: patch.collapsed ?? accepted.collapsed,
        maximized: patch.maximized ?? accepted.maximized,
        attention: patch.attention ?? accepted.attention,
        notResponding: patch.notResponding ?? accepted.notResponding,
        offDesktop: patch.offDesktop ?? accepted.offDesktop,
        taskButtonHidden: patch.taskButtonHidden ?? accepted.taskButtonHidden,
        pinned: patch.pinned ?? accepted.pinned,
        unsaved: patch.unsaved ?? accepted.unsaved,
      }),
      onAccepted,
      onCommitted,
    );
  }

  capture(): MountedWindowStateTransition {
    const state = this.#accepted;
    if (!state || !this.#hooks.current()) throw new Error("Window state is not admitted");
    const revision = this.#acceptedRevision;
    return {
      state,
      revision,
      current: () =>
        this.#hooks.current() && this.#accepted === state && this.#acceptedRevision === revision,
    };
  }

  #project(
    next: Readonly<WindowFrameProjectionState>,
    /** See revise(): this is a private bookkeeping seam, not an observer. */
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition {
    if (!this.#hooks.current()) throw new Error("Window attachment is stale");
    const previous = this.#accepted;
    const previousRevision = this.#acceptedRevision;
    const revision = this.#hooks.issueRevision();
    const prepared = this.#hooks.prepare({
      id: this.#hooks.id,
      revision,
      expectedAcceptedRevision: previousRevision,
      state: next,
    });

    try {
      this.#accepted = next;
      this.#acceptedRevision = revision;
      this.#hooks.commitAccepted(next, revision);
      prepared.commit();
    } catch (error) {
      this.#accepted = previous;
      this.#acceptedRevision = previousRevision;
      let rollbackFailed = false;
      try {
        this.#hooks.rollbackAccepted(previous, previousRevision);
      } catch {
        rollbackFailed = true;
      }
      try {
        prepared.rollback();
      } catch {
        rollbackFailed = true;
      }
      if (rollbackFailed) {
        try {
          this.#hooks.retire(error);
        } catch {
          // Preserve the projection failure that established fatal incoherence.
        }
      }
      throw error;
    }

    onAccepted?.();

    const isCurrent = (): boolean =>
      this.#hooks.current() && this.#accepted === next && this.#acceptedRevision === revision;
    const transition = { state: next, revision, current: isCurrent };
    let publicationFailed = false;
    let publicationError: unknown;
    try {
      onCommitted?.(transition);
    } catch (error) {
      publicationFailed = true;
      publicationError = error;
    }
    if (isCurrent()) {
      try {
        this.#hooks.publishAccepted(next, revision);
      } catch (error) {
        if (!publicationFailed) {
          publicationFailed = true;
          publicationError = error;
        }
      }
    }
    if (isCurrent()) {
      try {
        this.#hooks.suspend({ state: next, revision, current: isCurrent });
      } catch (error) {
        if (!publicationFailed) {
          publicationFailed = true;
          publicationError = error;
        }
      }
    }
    if (isCurrent()) {
      try {
        prepared.publish();
      } catch (error) {
        if (!publicationFailed) {
          publicationFailed = true;
          publicationError = error;
        }
        if (isCurrent()) {
          try {
            this.#hooks.retire(error);
          } catch {
            // Preserve the first publication failure.
          }
        }
      }
    }
    if (publicationFailed) throw publicationError;
    return transition;
  }
}
