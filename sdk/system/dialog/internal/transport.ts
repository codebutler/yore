// Remote Dialog transport installed inside an isolated app worker realm
// (#2703). On the main thread this stays null and dialog.ts / file-picker.ts
// mount dialogs directly; inside a worker `customDialog` builds its Window
// locally and presents through workerWindowHost, while standard message/file
// dialogs can forward to main over the worker RPC channel (for Talking Alerts
// and native file panels).

import type { MessageBoxOptions, MessageDialogOptions, PromptOptions } from "../../dialog.ts";
import { noteQuestion } from "../../../gui/internal/open-questions.ts";
import type { Window } from "../../../gui/toolkit.ts";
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
  const installed = noted(next);
  transport = installed;
  return () => {
    if (transport === installed) transport = null;
  };
}

/** The same, where this realm knows what the user is asked elsewhere. */
function noted(to: DialogWorkerTransport): DialogWorkerTransport {
  const asked = <T>(
    opts: { parent?: Window | null; signal?: AbortSignal | null; modal?: boolean },
    answer: Promise<T>,
  ): Promise<T> => {
    if (opts.modal !== false || opts.parent)
      noteQuestion(opts.parent, answer, { signal: opts.signal });
    return answer;
  };
  return {
    alert: (message, opts) => asked(opts, to.alert(message, opts)),
    confirm: (message, opts) => asked(opts, to.confirm(message, opts)),
    message: (message, opts) => asked(opts, to.message(message, opts)),
    prompt: (message, opts) => asked(opts, to.prompt(message, opts)),
    openFile: (opts) => asked(opts, to.openFile(opts)),
    openFiles: (opts) => asked(opts, to.openFiles(opts)),
    openFolder: (opts) => asked(opts, to.openFolder(opts)),
    saveFile: (opts) => asked(opts, to.saveFile(opts)),
  };
}

/** The active remote dialog transport, or null on the main thread. */
export function dialogWorkerTransport(): DialogWorkerTransport | null {
  return transport;
}
