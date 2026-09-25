import { linuxModeLabel } from "./mode.ts";
import type { LinuxBootProgress } from "./kernel-service.ts";

export type LinuxBootProgressPresentation = {
  title: string;
  text: string;
  value?: number;
  max?: number;
  finished?: boolean;
  failed?: boolean;
};

const mib = (bytes: number) => `${(bytes / 1048576).toFixed(0)} MB`;

const HOST_ENGINE_LOG = /^\[(?:wayland|vsock|snd|linux)\]|^Starting cpu /;

/** Host-side engine chatter that must not look like guest/kernel progress. */
export function isHostEngineLog(line: string): boolean {
  return HOST_ENGINE_LOG.test(line);
}

/** Guest /init and activation lines (`yore: …` from nix-wasm bootstrap). */
export function isUserspaceStatusLine(line: string): boolean {
  return line.startsWith("yore:");
}

/** Last printable guest/kernel line for the first-boot toast. */
export function lastGuestStatusLine(text: string): string | null {
  const esc = String.fromCharCode(27);
  const cleaned = text
    .split(esc)
    .map((chunk, i) => (i === 0 ? chunk : chunk.replace(/^\[[0-9;?]*[ -/]*[@-~]/, "")))
    .join("")
    .replace(/\r/g, "\n");
  const line = cleaned
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  if (!line || line.startsWith("[worker error]") || isHostEngineLog(line)) return null;
  return line.length > 72 ? `${line.slice(0, 71)}…` : line;
}

export function presentLinuxBootProgress(
  progress: LinuxBootProgress,
): LinuxBootProgressPresentation {
  const mode = linuxModeLabel(progress.mode);
  const title = `Linux — ${mode}`;
  switch (progress.stage) {
    case "preparing":
      return { title, text: `Preparing ${mode} Linux…` };
    case "restoring": {
      const hasBytes = progress.total != null && progress.total > 0 && progress.written != null;
      return {
        title,
        text: hasBytes
          ? `${progress.installed ? "Restoring" : "Creating"} the Linux system disk… ${mib(progress.written!)} / ${mib(progress.total!)}`
          : progress.installed
            ? "Restoring the installed system disk…"
            : "Creating the Linux system disk…",
        value: hasBytes ? progress.written : undefined,
        max: hasBytes ? progress.total : undefined,
      };
    }
    case "starting":
      return { title, text: `Starting ${mode} Linux…` };
    case "installing": {
      const written = progress.written ?? 0;
      const hasBytes = progress.total != null && progress.total > 0 && written > 0;
      const label = progress.file ? progress.file : "boot files";
      const userspace = !!progress.detail && isUserspaceStatusLine(progress.detail);
      // Leftover kernel/initramfs from a previous attempt is not this boot's
      // copy. Until /init prints `yore:` or a writer is in flight, say so.
      if (hasBytes && progress.copying === false && !userspace) {
        return {
          title,
          text: progress.detail ? `Starting Linux… ${progress.detail}` : "Starting userspace…",
        };
      }
      if (hasBytes && progress.copying === false) {
        return {
          title,
          text: progress.detail
            ? `Copied ${mib(written)}. ${progress.detail}`
            : `Copied ${mib(written)} of boot files. Waiting for the next file…`,
          value: written,
          max: progress.total,
        };
      }
      if (hasBytes) {
        return {
          title,
          text: `Copying ${label}… ${mib(written)} / ${mib(progress.total!)}`,
          value: written,
          max: progress.total,
        };
      }
      if (written > 0) {
        return { title, text: `Copying ${label}… ${mib(written)}` };
      }
      return {
        title,
        text: progress.detail
          ? `Starting Linux… ${progress.detail}`
          : "Starting the installed system…",
      };
    }
    case "saving": {
      const hasBytes = progress.total != null && progress.total > 0 && progress.written != null;
      return {
        title,
        text: hasBytes
          ? `Saving the Linux system… ${mib(progress.written!)} / ${mib(progress.total!)}`
          : "Saving the Linux system…",
        value: hasBytes ? progress.written : undefined,
        max: hasBytes ? progress.total : undefined,
      };
    }
    case "ready":
      return { title, text: `${mode} Linux is ready.`, finished: true };
    case "error":
      return {
        title,
        text: `Linux startup needs attention: ${progress.message}`,
        finished: true,
        failed: true,
      };
  }
}
