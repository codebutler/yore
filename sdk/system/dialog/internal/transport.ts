// Remote Dialog transport installed inside an isolated app worker realm
// (#2703). On the main thread this stays null and dialog.ts / file-picker.ts
// mount dialogs directly; inside a worker `customDialog` builds its Window
// locally and presents through workerWindowHost, while standard message/file
// dialogs can forward to main over the worker RPC channel (for Talking Alerts
// and native file panels).

import type { MessageBoxOptions, MessageDialogOptions, PromptOptions } from "../../dialog.ts";
import type { OpenFileOptions, OpenFolderOptions, SaveFileOptions } from "./file-picker.ts";

export interface DialogWorkerTransport {
  alert(message: string, opts: MessageDialogOptions): Promise<void>;
  confirm(message: string, opts: MessageDialogOptions): Promise<boolean>;
  message(message: string, opts: MessageBoxOptions): Promise<string | null>;
  prompt(message: string, opts: PromptOptions): Promise<string | null>;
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
