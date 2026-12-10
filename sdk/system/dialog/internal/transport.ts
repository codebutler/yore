// Remote Dialog transport installed inside an isolated app worker realm
// (#2703). On the main thread this stays null and dialog.ts / file-picker.ts
// mount dialogs directly; inside a worker it forwards standard dialogs,
// file pickers, color pickers, and custom widget-body dialogs to main over the
// worker RPC channel (mapping parent/owner windows by WindowRef).

import type { Color } from "../../../std/color.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import type {
  ColorDialogOptions,
  MessageBoxOptions,
  MessageDialogOptions,
  PromptOptions,
} from "../../dialog.ts";
import type { OpenFileOptions, OpenFolderOptions, SaveFileOptions } from "./file-picker.ts";
import type { CustomDialogOptions } from "./open-dialog.ts";

export interface RemoteCustomDialogHandle {
  result(): Promise<JsonValue>;
  setPrimaryEnabled(enabled: boolean): void;
  accept(): void;
  dismiss(): void;
}

export interface DialogWorkerTransport {
  alert(message: string, opts: MessageDialogOptions): Promise<void>;
  confirm(message: string, opts: MessageDialogOptions): Promise<boolean>;
  message(message: string, opts: MessageBoxOptions): Promise<string | null>;
  prompt(message: string, opts: PromptOptions): Promise<string | null>;
  color?(color: Color | null | undefined, opts: ColorDialogOptions): Promise<Color | null>;
  custom?(opts: CustomDialogOptions): RemoteCustomDialogHandle;
  openFile(opts: OpenFileOptions): Promise<string | null>;
  openFiles(opts: OpenFileOptions): Promise<string[] | null>;
  openFolder(opts: OpenFolderOptions): Promise<string | null>;
  saveFile(opts: SaveFileOptions): Promise<string | null>;
}

let transport: DialogWorkerTransport | null = null;

/** Install the remote dialog transport for an app worker realm. */
export function setDialogWorkerTransport(next: DialogWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote dialog transport, or null on the main thread. */
export function dialogWorkerTransport(): DialogWorkerTransport | null {
  return transport;
}
