// The UI environment a headless Wren run lives in: the Tests panel's test
// VM and the program under test (program-host.ts), and through it the
// design preview. It is `createSandboxEnvironment` (sdk/gui) with the run's
// Files fake as its files, so `Image.file`, FileList and FolderList read
// what the test seeded, and a window, a floating panel, a popover or a
// persisted split there never reaches the page's desktop.

import { promiseFrom } from "../../../std/promise.ts";
import {
  createSandboxEnvironment,
  type SandboxWindow,
} from "../../../gui/internal/sandbox-environment.ts";
import type { FileHost } from "../../../gui/internal/host-services.ts";
import { vfsFolder } from "../../../system/files/internal/vfs-folders.ts";
import type { FolderName } from "../../../system/files.ts";
import type { FakeFilesApi } from "./fakes.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";

/** The MIME types a fake file's URL is given, by extension; any other is
 *  `application/octet-stream`. */
const MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  html: "text/html",
};

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A file's text as a data URL. The fakes keep text, and bytes as text one
 *  character per byte (as Wren hands bytes over): text whose every
 *  character fits in a byte is those bytes, base64; other text is its
 *  UTF-8, percent-encoded. */
function dataUrl(path: string, text: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  const mime = MIME[ext] ?? "application/octet-stream";
  // oxlint-disable-next-line no-control-regex
  return /^[\u0000-ÿ]*$/.test(text)
    ? `data:${mime};base64,${btoa(text)}`
    : `data:${mime};charset=utf-8,${encodeURIComponent(text)}`;
}

/** The files of a run, as its widgets read them: the Files fake, at the
 *  time they ask (a test's reset clears it). A file's URL is a data URL of
 *  its contents; a folder's entries are what the fake lists there. */
export function fakeFileHost(files: FakeFilesApi): FileHost {
  return {
    fileUrl: (path) => {
      return promiseFrom(() => {
        const text = files.read(path);
        return text === null ? null : dataUrl(path, text);
      });
    },
    listFolder: (path) =>
      promiseFrom(() =>
        files.list(path).map((entry) => {
          const type = files.type(entry);
          return type === null ? { name: nameOf(entry) } : { name: nameOf(entry), type };
        }),
      ),
    // The fake files are laid out as the Yore VFS is.
    folder: (name) => vfsFolder(name as FolderName),
  };
}

/** A run's own UI environment over its Files fake (see the file comment). */
export function runSandbox(files: FakeFilesApi, onWindow?: (shown: SandboxWindow) => void) {
  return createSandboxEnvironment({
    files: fakeFileHost(files),
    ...(onWindow ? { onWindow } : {}),
  });
}

/** End a run's sandbox. A widget that fails to dispose is reported, never
 *  an error of the run: it must not replace the error that ended it, nor
 *  stop the rest of the teardown (the VM, the recorders). */
export function endSandbox(environment: UiEnvironment): void {
  try {
    environment.dispose();
  } catch (error) {
    console.warn("[wren-tests] the sandbox's teardown failed:", error);
  }
}
