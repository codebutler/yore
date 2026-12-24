// Sync's own way to files. The records of the synced folders are closed to
// programs that did not come with Yore, and in a browser, once such a program
// has run, to all work that does not say whose it is (files/internal/
// closed-records.ts). This is the service's.
import * as files from "../../files.ts";
import { byDesktop } from "../../program/internal/calling.ts";

export const list = byDesktop(files.list);
export const mkdir = byDesktop(files.mkdir);
export const moveToTrash = byDesktop(files.moveToTrash);
export const openWrite = byDesktop(files.openWrite);
export const readBlob = byDesktop(files.readBlob);
export const remove = byDesktop(files.remove);
export const rename = byDesktop(files.rename);
export const stat = byDesktop(files.stat);
export const write = byDesktop(files.write);
