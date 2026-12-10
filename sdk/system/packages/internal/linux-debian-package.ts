import { prefetchDebianImage } from "../../../platform/vendors/unkernel/client.ts";
import { requestPersistence } from "../../storage.ts";
import {
  removeDebianImagePieces,
  deleteDebianChanges,
} from "../../../platform/vendors/unkernel/image-cache.ts";
import { removeLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { acquireResourceLock } from "../../locks.ts";
import { notifyProgress } from "../../notify.ts";
import {
  resolveDebianImage,
  bootVersionKey,
  offlineVersionKey,
  pendingResetKey,
} from "./linux-debian-channel.ts";

export async function makeDebianOffline() {
  const lock = await acquireResourceLock("yore.linux.debian.download");
  if (!lock) throw new Error("Debian download is open in another tab");
  try {
    await requestPersistence();
    const image = await resolveDebianImage();
    const job = notifyProgress("Downloading Debian for offline use", { title: "Linux" });
    try {
      await prefetchDebianImage(
        { url: image.url, bytes: image.bytes, cache: "linux-debian-" + image.version },
        (value, max) => {
          job.update({ value, max });
        },
      );
      writeLocalStorage(offlineVersionKey, image.version);
      job.done("Debian is available offline");
    } catch (error) {
      job.done("Debian download failed");
      throw error;
    }
  } finally {
    await lock.release();
  }
}
export async function removeDebian() {
  const lock = await acquireResourceLock("yore.linux.debian");
  if (!lock) throw new Error("Linux is open in another tab");
  try {
    const download = await acquireResourceLock("yore.linux.debian.download");
    if (!download) throw new Error("Debian download is open in another tab");
    try {
      await deleteDebianChanges();
      await removeDebianImagePieces();
      removeLocalStorage(offlineVersionKey);
      removeLocalStorage(bootVersionKey);
      removeLocalStorage(pendingResetKey);
    } finally {
      await download.release();
    }
  } finally {
    await lock.release();
  }
}
