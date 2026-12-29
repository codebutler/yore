// How much the scripts of one page may say, counted in their own thread: what
// is over it never reaches the process that serves the pages, however fast a
// script says it. (That process counts what a page keeps, sdk/wren/page-vm.ts.)
import type { Response } from "../../../sdk/wren/worker-protocol.ts";

/** Far more than a page may have (`MAX_BYTES`), in characters. */
const OUTPUT = 4 * 1024 * 1024;

/** Each message has a weight of its own: there may be many of nothing. */
function weightOf(message: Response): number {
  if (message.type === "write") return 1 + message.text.length;
  if (message.type !== "post") return 0;
  const { name, arg, frames = "" } = message;
  let sum = 1 + name.length + frames.length;
  for (const each of typeof arg === "string" ? [arg] : arg)
    if (typeof each === "string" || each instanceof Uint8Array) sum += each.length;
  return sum;
}

/** Throws where a message goes over it, which ends the script. */
export function outputLimit(most = OUTPUT): (message: Response) => void {
  let said = 0;
  return (message) => {
    said += weightOf(message);
    if (said > most) throw new Error("It writes too much");
  };
}
