/** Neutral facts and mechanical effects for the Step 3 checkbox/radio bridge.
 * GUI eligibility, event responses, group choice, and authored revisions do
 * not cross this adapter contract. */

import type { WidgetEvent, WidgetEventResponse, WidgetId } from "./types.ts";

export type CheckControlKind = "checkbox" | "radio";
export type CheckActivationCause = "pointer" | "keyboard" | "assistive" | "programmatic";

export interface CheckObservation {
  readonly id: WidgetId;
  readonly checked: boolean;
}

export type CheckControlInput =
  | {
      readonly type: "check-pointer";
      readonly id: WidgetId;
      readonly operation: number;
      readonly phase: "down" | "up" | "cancel";
      readonly inside: boolean;
      readonly sample: Omit<
        Extract<WidgetEvent, { readonly type: "pointer" }>,
        "type" | "id" | "phase"
      >;
    }
  | {
      readonly type: "check-native-pointer";
      readonly id: WidgetId;
      readonly operation: number;
      readonly phase: "down" | "cancel";
      readonly pointerId: number;
    }
  | {
      readonly type: "check-key";
      readonly id: WidgetId;
      readonly operation: number;
      readonly sample: Omit<Extract<WidgetEvent, { readonly type: "key" }>, "type" | "id">;
    }
  | {
      readonly type: "check-programmatic-activation";
      readonly id: WidgetId;
      readonly operation: number;
    }
  | {
      /** The browser has already performed its provisional checked changes. */
      readonly type: "check-native-provisional";
      readonly id: WidgetId;
      readonly operation: number;
      readonly cause: CheckActivationCause;
      readonly sample: Omit<Extract<WidgetEvent, { readonly type: "press" }>, "type" | "id">;
      readonly observed: readonly CheckObservation[];
    }
  | {
      /** Final native values after change or the bounded after-click fallback. */
      readonly type: "check-native-settlement";
      readonly id: WidgetId;
      readonly operation: number;
      readonly observed: readonly CheckObservation[];
      readonly notification: "change" | "none";
    }
  | {
      readonly type: "check-operation-cancel";
      readonly id: WidgetId;
      readonly operation: number;
      readonly reason: "native-cancel" | "focus-loss" | "detached" | "disposed";
    };

export type CheckControlEffect =
  | { readonly type: "none" }
  | {
      /** Restore local provisional values only; group/name projection uses the
       * prepared transaction hook below. */
      readonly type: "restore-native-checks";
      readonly revision: number;
      readonly values: readonly CheckObservation[];
    };

export interface CheckControlResult {
  readonly handled: boolean;
  readonly response: WidgetEventResponse;
  readonly nativeDefault: "allow" | "suppress";
  readonly effect: CheckControlEffect;
}

export interface CheckExecutorConfig {
  readonly checkbox: {
    readonly pointer: "shared" | "native-peer";
    readonly key: "shared" | "native-peer";
    readonly programmatic: "shared" | "native-peer";
  };
  readonly radio: {
    readonly pointer: "shared" | "native-peer";
    readonly key: "shared" | "native-peer";
    readonly programmatic: "shared" | "native-peer";
    readonly arrows: "shared";
  };
}

export interface NativeCheckKeyCorrelation {
  readonly id: WidgetId;
  readonly operation: number;
  readonly key: " ";
  readonly phase: "down" | "up" | "cancel";
}

export interface CheckProjectionValue {
  readonly id: WidgetId;
  readonly checked: boolean;
  /** Semantic group. Null/empty means an isolated native radio name. */
  readonly group: string | null;
}

export interface PreparedCheckProjection {
  /** Assign final names, checked properties, and matching ARIA without callbacks. */
  commit(): void;
  /** Restore captured names, checked properties, and ARIA. */
  rollback(): void;
  /** Publish/invalidate only after every affected root has committed. */
  publish(): void;
}

/** Adapter-facing subset merged into WidgetHostInputSink in the integration slice. */
export interface CheckHostInputContract {
  readonly groupNamespace: string;
  beginCheckOperation(id: WidgetId, cause: CheckActivationCause): number;
  check(input: CheckControlInput): CheckControlResult;
}

/** Mechanical renderer subset merged into WidgetRenderer in the integration slice. */
export interface CheckRendererContract<TTree> {
  prepareCheckProjection(
    tree: TTree,
    revision: number,
    values: readonly CheckProjectionValue[],
  ): PreparedCheckProjection;
  prepareCheckKey?(tree: TTree, correlation: NativeCheckKeyCorrelation): void;
  requestCheckActivation?(tree: TTree, id: WidgetId, operation: number): void;
  projectCheckPressed?(tree: TTree, id: WidgetId, pressed: boolean): void;
}
