// The Mac's own Open and Save panels and Move to Trash, as a host's file
// panels (`sdk/platform/file-panels.ts`). The panels are AppKit's
// NSOpenPanel/NSSavePanel (`file-panels.mm`), reached through native Skia's
// `ys_host_file_panel_*` exports. AppKit runs on the main thread, which Bun
// shares, so a panel is started and then polled; nothing waits in a modal
// loop.

import type { Window } from "../../../gui/toolkit.ts";
import type { FilePanelHost, FilePanelRequest } from "../../file-panels.ts";

/** The native Skia owner's file-panel calls (`createNativeSkia`). */
export interface NativeFilePanels {
  openFilePanel(request: string, host?: number): void;
  filePanelStatus():
    | { readonly state: "pending" | "cancelled" }
    | { readonly state: "picked"; readonly paths: string[] };
  cancelFilePanel(): boolean;
  trash(path: string): string;
}

export interface NativeFilePanelOptions {
  /** The native host handle of the window a panel belongs to, or null when it
   *  has none: the panel then opens free-standing. None given: every panel is
   *  free-standing. */
  readonly parentHandle?: (window: Window) => number | null;
  /** Waits between status polls (50 ms when none). */
  readonly wait?: () => Promise<void>;
}

const POLL_MS = 50;

// Yore's file kinds and the MIME wildcards as Uniform Type Identifiers.
const TYPE_IDENTIFIERS: Readonly<Record<string, string>> = {
  note: "public.text",
  image: "public.image",
  music: "public.audio",
  movie: "public.movie",
  "text/*": "public.text",
  "image/*": "public.image",
  "audio/*": "public.audio",
  "video/*": "public.movie",
};

/** A request as the JSON the native panel reads. */
function nativeRequest(request: FilePanelRequest): string {
  const extensions: string[] = [];
  const mimeTypes: string[] = [];
  const typeIdentifiers: string[] = [];
  // "file" is any file: a filter would only narrow it.
  const types = request.types?.includes("file") ? [] : (request.types ?? []);
  for (const type of types) {
    const identifier = TYPE_IDENTIFIERS[type];
    if (identifier) typeIdentifiers.push(identifier);
    else if (type.startsWith(".")) extensions.push(type.slice(1));
    else if (type.includes("/")) mimeTypes.push(type);
  }
  return JSON.stringify({
    mode: request.mode,
    multiple: request.mode !== "save" && request.multiple === true,
    ...(request.title ? { title: request.title } : {}),
    ...(request.message ? { message: request.message } : {}),
    ...(request.okLabel ? { okLabel: request.okLabel } : {}),
    ...(request.startPath ? { startPath: request.startPath } : {}),
    ...(request.defaultName ? { defaultName: request.defaultName } : {}),
    extensions,
    mimeTypes,
    typeIdentifiers,
  });
}

/** The Mac's file panels as a `FilePanelHost`. One panel shows at a time; a
 *  pick made while one shows is refused. */
export function createNativeFilePanelHost(
  native: NativeFilePanels,
  options: NativeFilePanelOptions = {},
): FilePanelHost {
  const wait = options.wait ?? (() => new Promise<void>((resolve) => setTimeout(resolve, POLL_MS)));
  let showing = false;
  return {
    // NSOpenPanel is a window of its own: nothing can be a tab of it.
    embeddable: false,
    async pick(request, signal) {
      if (signal?.aborted) return null;
      if (showing) throw new Error("A file panel is already showing");
      const parent = request.parent ? (options.parentHandle?.(request.parent) ?? null) : null;
      native.openFilePanel(nativeRequest(request), parent ?? 0);
      showing = true;
      const cancel = () => {
        native.cancelFilePanel();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        for (;;) {
          const outcome = native.filePanelStatus();
          // An abort answers null even when the panel closed with a pick.
          if (outcome.state === "picked") return signal?.aborted ? null : outcome.paths;
          if (outcome.state === "cancelled") return null;
          await wait();
        }
      } finally {
        showing = false;
        signal?.removeEventListener("abort", cancel);
      }
    },
    trash(path) {
      return Promise.resolve().then(() => native.trash(path));
    },
  };
}
