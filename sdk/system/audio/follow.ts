// The volume as it changes, whoever changes it: this program, the taskbar, a
// key, another program. Where the computer keeps it (Linux) a program is told
// of others' changes only while it asks to be.
//
// TypeScript only: no Wren service.
import { systemSoundHost } from "../../platform/system-sound.ts";
import { audioProp } from "./internal/volume.ts";

/** Calls `changed` now and at every change, until the answer is called. */
export function followVolume(changed: () => void): () => void {
  const quiet = audioProp.on(changed);
  // The sound's own changes are followed for whoever hears the devices.
  const unfollow = systemSoundHost()?.subscribeDevices(() => {});
  return () => {
    quiet();
    unfollow?.();
  };
}
