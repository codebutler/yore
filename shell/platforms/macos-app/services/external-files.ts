// Files dropped from Finder on a widget that takes file drops. The app's
// files are the Mac's own, so a dropped file is its own path: nothing is
// copied. A drop with no path of its own (a promise drop: a Mail
// attachment, the files the native host made for it in a temporary
// folder) is copied to the Desktop, as Finder would save it. Given to an
// app whose code reaches the toolkit's drop targets.

import type { ExternalDropFile } from "../../../../sdk/platform/renderer/file-transfer-contract.ts";
import { folder, mkdir, uniqueName, writeBlob } from "../../../../sdk/system/files.ts";
import { notify } from "../../../../sdk/system/notify.ts";
import type { SingleAppBinding } from "../runtime.ts";

/** Writes `file` (a folder: its tree) into `parent`; returns its path. */
async function copyInto(parent: string, file: ExternalDropFile): Promise<string> {
  const name = await uniqueName(parent, file.name);
  const path = `${parent}/${name}`;
  if ("children" in file) {
    await mkdir(path);
    for (const child of file.children) await copyInto(path, child);
  } else {
    await writeBlob(path, file.bytes);
  }
  return path;
}

/** Where each dropped file is: its own path, or the copy made of it. */
export async function placeDroppedFiles(
  files: readonly ExternalDropFile[],
  desktop: () => string,
): Promise<string[]> {
  const paths: string[] = [];
  for (const file of files) paths.push(file.path ?? (await copyInto(desktop(), file)));
  return paths;
}

const bindExternalFiles: SingleAppBinding = (host) =>
  host.provide("externalFiles", {
    async import(files) {
      try {
        return await placeDroppedFiles(files, () => folder("desktop"));
      } catch (error) {
        console.error("[macos-app] could not take the dropped files", error);
        notify(
          `Couldn’t take the dropped files: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
    },
    reportError(error) {
      console.error("[macos-app] could not read the dropped files", error);
      notify(
        `Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
export default bindExternalFiles;
