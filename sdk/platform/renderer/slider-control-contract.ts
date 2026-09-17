/** Renderer-neutral facts and mechanical effects for the Slider bridge.
 * Value choice, normalization, commit policy, public events, and authored
 * revisions remain GUI-owned. */

import type { WidgetEvent, WidgetEventResponse, WidgetId } from "./types.ts";

export type SliderExecutor = "shared" | "native-peer";
export type SliderInputCause = "pointer" | "keyboard" | "assistive";

export interface SliderExecutionContract {
  readonly pointer: SliderExecutor;
  readonly key: SliderExecutor;
}

export type SliderControlInput =
  | {
      readonly type: "slider-pointer";
      readonly id: WidgetId;
      readonly operation: number;
      readonly phase: "down" | "move" | "up" | "cancel";
      readonly pointerId: number;
      /** Null when the host cannot derive usable geometry. Public pointer and
       * lifecycle delivery still proceed without changing the value. */
      readonly fraction: number | null;
      readonly onThumb: boolean;
      /** Canvas stream transport is distinct from Slider logical capture. */
      readonly streamCapture: "confirmed" | "refused" | "lost";
      readonly sample: Omit<
        Extract<WidgetEvent, { readonly type: "pointer" }>,
        "type" | "id" | "phase"
      >;
    }
  | {
      readonly type: "slider-native-pointer";
      readonly id: WidgetId;
      /** Activation phases carry their correlated operation. Hover/move may
       * have no native range operation while still publishing public pointer. */
      readonly operation: number | null;
      readonly phase: "down" | "move" | "up" | "cancel" | "enter" | "leave";
      readonly sample: Omit<
        Extract<WidgetEvent, { readonly type: "pointer" }>,
        "type" | "id" | "phase"
      >;
    }
  | {
      readonly type: "slider-key";
      readonly id: WidgetId;
      readonly operation: number;
      readonly sample: Omit<Extract<WidgetEvent, { readonly type: "key" }>, "type" | "id">;
    }
  | {
      readonly type: "slider-native-input";
      readonly id: WidgetId;
      readonly operation: number;
      readonly cause: SliderInputCause;
      /** Native serialized observation, normalized by GUI before acceptance. */
      readonly observedValue: string;
    }
  | {
      readonly type: "slider-native-change";
      readonly id: WidgetId;
      readonly operation: number;
      readonly observedValue: string;
      readonly notification: "change" | "none";
    }
  | {
      readonly type: "slider-capture-result";
      readonly id: WidgetId;
      readonly operation: number;
      readonly pointerId: number;
      readonly result: "confirmed" | "refused" | "lost";
    }
  | {
      readonly type: "slider-operation-cancel";
      readonly id: WidgetId;
      readonly operation: number;
      readonly reason:
        | "pointer-cancel"
        | "focus-loss"
        | "disabled"
        | "hidden"
        | "detached"
        | "disposed"
        | "superseded";
    };

export type SliderControlEffect =
  | {
      readonly type: "request-logical-capture";
      readonly operation: number;
      readonly pointerId: number;
    }
  | {
      readonly type: "release-logical-capture";
      readonly operation: number;
      readonly pointerId: number;
    }
  | {
      /** Restore the GUI-authoritative value after a stale native observation. */
      readonly type: "restore-native-value";
      readonly revision: number;
      readonly value: string;
    };

export interface SliderControlResult {
  readonly handled: boolean;
  readonly response: WidgetEventResponse;
  readonly nativeDefault: "allow" | "suppress";
  readonly effects: readonly SliderControlEffect[];
}

export interface NativeSliderKeyCorrelation {
  readonly id: WidgetId;
  readonly operation: number;
  readonly key: string;
  readonly phase: "down" | "up" | "cancel";
}

export interface SliderProjectionValue {
  readonly id: WidgetId;
  readonly value: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export interface PreparedSliderProjection {
  commit(): void;
  rollback(): void;
  publish(): void;
}

export interface SliderHostInputContract {
  beginSliderOperation(id: WidgetId, cause: SliderInputCause): number;
  slider(input: SliderControlInput): SliderControlResult;
}

export interface SliderRendererContract<TTree> {
  /** Revisions are monotonic per Slider attachment. Preparing Slider A at
   * revision 1 must not invalidate Slider B's independent revision 1. Hosts
   * discard the per-id issued/accepted/token ledger when that attachment is
   * retired. */
  prepareSliderProjection(
    tree: TTree,
    revision: number,
    value: SliderProjectionValue,
  ): PreparedSliderProjection;
  /** Executor-specific hooks. Mount validation requires prepareSliderKey for
   * native-peer key execution, and active/capture hooks for shared pointer
   * execution. Hosts must not silently omit a declared capability. */
  prepareSliderKey?(tree: TTree, correlation: NativeSliderKeyCorrelation): void;
  projectSliderActive?(tree: TTree, id: WidgetId, active: boolean): void;
  /** Exceptional/lifecycle cleanup for one previously confirmed shared
   * logical capture. Normal ingress returns release through SliderControlResult. */
  releaseSliderCapture?(tree: TTree, id: WidgetId, operation: number, pointerId: number): void;
}
