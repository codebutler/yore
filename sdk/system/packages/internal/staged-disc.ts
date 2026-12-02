// Downloads hold shared locks while using distinct scratch files. Recovery
// only sweeps the directory when no tab is using it.
import { workerHost } from "../../../platform/worker-host.ts";
import type { DiscRecord, DiscWriteRecord } from "./install.ts";

const STAGING = "yore-package-downloads";
export interface DiscDownload {
  url: string;
  bytes: number;
  sha256: string;
}
export interface StageRequest extends DiscDownload {
  file: FileSystemFileHandle;
}
export interface VerifiedStage {
  handle: FileSystemFileHandle;
  attempt: string;
}
export type AdoptDisc = (
  path: string,
  options: VerifiedStage & {
    bytes: number;
    replaces: string | null;
    record: Omit<DiscWriteRecord, "blob">;
  },
) => Promise<DiscRecord | null>;
type PublishDisc = (blob: Blob, stage?: VerifiedStage) => Promise<DiscRecord>;
export type StageReply =
  | { type: "unsupported" }
  | { type: "progress"; loaded: number }
  | { type: "verified"; blob: Blob }
  | { type: "error"; message: string };

export type StageDisc = (
  download: DiscDownload & { pkgId: string },
  signal: AbortSignal,
  progress: (loaded: number) => void,
  publish: PublishDisc,
  installed: () => Promise<DiscRecord | null>,
) => Promise<DiscRecord | null>;

// The DOM declarations include these members even on browsers which omit them.
function canStage(host: { storage?: Partial<StorageManager>; locks?: LockManager }): boolean {
  return typeof host.storage?.getDirectory === "function" && !!host.locks;
}

export function recoverPackageStage(): void {
  if (!canStage(navigator)) return;
  void navigator.locks
    .request(STAGING, { ifAvailable: true }, async (lock) => {
      if (lock)
        await (await navigator.storage.getDirectory()).removeEntry(STAGING, { recursive: true });
    })
    .catch(() => {
      /* No stage on a clean boot, or storage unavailable. */
    });
}

async function streamVerified(
  request: StageRequest,
  signal: AbortSignal,
  progress: (loaded: number) => void,
): Promise<Blob | null> {
  const owned = workerHost().createModuleWorker(new URL("./stage-worker.ts", import.meta.url));
  const cancel = () => {
    owned.worker.postMessage("cancel");
  };
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      signal.throwIfAborted();
      owned.signal.throwIfAborted();
      const abort = () => {
        reject(new DOMException("Download interrupted", "AbortError"));
      };
      signal.addEventListener("abort", cancel, { once: true });
      owned.signal.addEventListener("abort", abort, { once: true });
      owned.worker.onmessage = ({ data }: MessageEvent<StageReply>) => {
        switch (data.type) {
          case "unsupported":
            resolve(null);
            break;
          case "progress":
            progress(data.loaded);
            break;
          case "verified":
            resolve(data.blob);
            break;
          case "error":
            if (signal.aborted) abort();
            else reject(new Error(data.message));
            break;
        }
      };
      owned.worker.onerror = (event) => {
        reject(new Error(event.message || "Disc download worker failed"));
      };
      try {
        owned.worker.postMessage(request);
      } catch (error) {
        if (error instanceof DOMException && error.name === "DataCloneError") resolve(null);
        else reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    await owned.dispose();
  }
}

async function useScratch(
  download: DiscDownload,
  signal: AbortSignal,
  progress: (loaded: number) => void,
  publish: PublishDisc,
): Promise<DiscRecord | null> {
  return navigator.locks.request(STAGING, { mode: "shared", signal }, async () => {
    let dir: FileSystemDirectoryHandle;
    let file: FileSystemFileHandle;
    const name = crypto.randomUUID();
    try {
      const root = await navigator.storage.getDirectory();
      dir = await root.getDirectoryHandle(STAGING, { create: true });
      file = await dir.getFileHandle(name, { create: true });
    } catch (error) {
      if (
        error instanceof DOMException &&
        ["SecurityError", "NotAllowedError", "NotSupportedError", "InvalidStateError"].includes(
          error.name,
        )
      )
        return null;
      throw error;
    }
    try {
      const blob = await streamVerified({ ...download, file }, signal, progress);
      signal.throwIfAborted();
      return blob && (await publish(blob, { handle: file, attempt: name }));
    } finally {
      // A failed cleanup is retried on the next idle desktop boot. Publication
      // may already have committed and must not be reported as a failed save.
      await dir.removeEntry(name).catch((error: unknown) => {
        // Successful adoption moved the file out of this directory.
        if (error instanceof DOMException && error.name === "NotFoundError") return;
        console.warn("[packages-install] deferred staging cleanup", error);
      });
    }
  });
}

export const stageBrowserDisc: StageDisc = async (
  download,
  signal,
  progress,
  publish,
  installed,
) => {
  if (!canStage(navigator)) return null;
  // A caller can see the old version while another request is installing it.
  // Re-read the receipt under the lock for this package.
  return navigator.locks.request(`${STAGING}/${download.pkgId}`, { signal }, async () => {
    const current = await installed();
    signal.throwIfAborted();
    return current ?? useScratch(download, signal, progress, publish);
  });
};
