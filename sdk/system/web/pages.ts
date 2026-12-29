// What is a page of a YoreNet site. The browser's filesystem keeps a page as a
// record that carries its text; on a real disk it is a file, known by its name.
import { readBlob } from "../files.ts";

/** What a page is told by, of a record or a listing's entry. */
export interface PageEntry {
  readonly type?: string;
  readonly name?: string;
  readonly path?: string;
  readonly body?: unknown;
}

/** Whether `entry` is a page: a web page, a note, or a file named like one. */
export function isPage(entry: PageEntry): boolean {
  if (entry.type === "webpage" || entry.type === "note") return true;
  return entry.type === "file" && /\.(html?|md|markdown)$/i.test(entry.name ?? "");
}

/** The text of a page as its author wrote it. */
export async function pageText(entry: PageEntry): Promise<string> {
  if (typeof entry.body === "string") return entry.body;
  if (entry.type !== "file" || !entry.path) return "";
  return (await readBlob(entry.path)).text();
}
