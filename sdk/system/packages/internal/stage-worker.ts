import { Sha256 } from "./verify.ts";
import type { StageRequest, StageReply } from "./staged-disc.ts";

interface SyncFile {
  write(bytes: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
}
function post(reply: StageReply) {
  self.postMessage(reply);
}

async function stage({ url, bytes, sha256, file }: StageRequest, signal: AbortSignal) {
  const handle = file as FileSystemFileHandle & {
    createSyncAccessHandle?: () => Promise<SyncFile>;
  };
  if (!handle.createSyncAccessHandle) {
    post({ type: "unsupported" });
    return;
  }
  let access: SyncFile;
  try {
    access = await handle.createSyncAccessHandle();
  } catch (error) {
    if (
      error instanceof DOMException &&
      ["SecurityError", "NotAllowedError", "NotSupportedError", "InvalidStateError"].includes(
        error.name,
      )
    ) {
      post({ type: "unsupported" });
      return;
    }
    throw error;
  }
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
    if (!response.body) throw new Error("Response has no body");
    const reader = response.body.getReader();
    const sha = new Sha256();
    let loaded = 0;
    let lastProgress = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.length > bytes) throw new Error("Package length mismatch");
      sha.update(value);
      if (access.write(value, { at: loaded }) !== value.length)
        throw new Error("Incomplete disc write");
      loaded += value.length;
      if (loaded - lastProgress >= 1024 * 1024 || loaded === bytes) {
        post({ type: "progress", loaded });
        lastProgress = loaded;
      }
    }
    if (loaded !== bytes) throw new Error("Package length mismatch");
    if (sha.digest() !== sha256.toLowerCase()) throw new Error("Checksum mismatch");
    access.flush();
  } finally {
    access.close();
  }
  post({ type: "verified", blob: (await file.getFile()).slice() });
}
const controller = new AbortController();
self.onmessage = ({ data }: MessageEvent<StageRequest | "cancel">) => {
  if (data === "cancel") {
    controller.abort();
    return;
  }
  void stage(data, controller.signal).catch((error: unknown) => {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  });
};
