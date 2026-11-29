import type { EditingSelection } from "./editing-session-contract.ts";
import type { ThemeColor } from "../../platform/renderer/color-contract.ts";

// Collaboration data shared with renderers; no Yjs implementation dependency.

export interface RemoteEditingSelection extends EditingSelection {
  readonly client: number;
  readonly name: string;
  readonly color: ThemeColor;
}
export type CollaborationEdits = readonly { from: number; to: number; text: string }[];
