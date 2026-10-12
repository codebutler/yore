import type {
  RichEditingCommand,
  RichEditingInput,
  RichWorkerSnapshot,
} from "../../../platform/renderer/rich-editing-contract.ts";
export type { RichWorkerSnapshot } from "../../../platform/renderer/rich-editing-contract.ts";
export type RichWorkerRequest = {
  readonly id: number;
  readonly debug?: boolean;
  readonly policyReply: SharedArrayBuffer;
  readonly operation:
    | { readonly type: "open"; readonly source: string }
    | {
        readonly type: "input";
        readonly command: RichEditingInput;
        readonly readOnly: boolean;
      }
    | {
        readonly type: "apply";
        readonly baseRevision: number;
        readonly command: RichEditingCommand;
        readonly readOnly: boolean;
      };
};
export type RichWorkerReply =
  | {
      readonly type: "debug";
      readonly id: number;
      readonly phase: string;
      readonly details: Record<string, unknown>;
    }
  | { readonly type: "policy"; readonly id: number; readonly href: string }
  | {
      readonly type: "result";
      readonly id: number;
      readonly ok: true;
      readonly snapshot: RichWorkerSnapshot;
    }
  | { readonly type: "result"; readonly id: number; readonly ok: false; readonly error: unknown };
