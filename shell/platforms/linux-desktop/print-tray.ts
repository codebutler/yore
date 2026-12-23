// What is being printed, in the tray: there while something is, or is stuck.
import { Color, Menu } from "../../../sdk/gui/toolkit.ts";
import type { PrintingHost, PrintJob } from "../../../sdk/platform/printing.ts";
import { notify } from "../../../sdk/system/notify.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { keepTrayIcon } from "./tray-icon.ts";

/** What the icon says of `jobs`: the one that waits for somebody first. */
export function printingLabel(jobs: readonly PrintJob[]): string {
  const stuck = jobs.find((each) => each.state === "stuck");
  if (stuck) return `${plainName(stuck.printer)}: ${stuck.trouble ?? "It has stopped."}`;
  const [first] = jobs;
  if (!first) return "";
  return jobs.length > 1
    ? `Printing ${String(jobs.length)} documents`
    : `Printing “${plainName(first.title)}”`;
}

/** Shows what `host` prints until `ended` aborts. */
export function showPrinting(
  ended: AbortSignal,
  host: Pick<PrintingHost, "read" | "subscribe">,
  openQueue: () => void,
): void {
  const jobs = signal<readonly PrintJob[]>(host.read()?.jobs ?? []);
  const stop = host.subscribe(() => {
    jobs.set(host.read()?.jobs ?? []);
  });
  ended.addEventListener("abort", stop, { once: true });
  keepTrayIcon("system-printing", ended, () => {
    const now = jobs.get();
    if (!now.length) return null;
    const menu = now
      .slice(0, 8)
      .reduce((all, { title }) => all.add(new Menu(plainName(title)).header()), new Menu());
    return {
      icon: "px-printer",
      label: printingLabel(now),
      ...(now.some((each) => each.state === "stuck") ? { color: Color.warning } : {}),
      menu: menu.add(new Menu("Print Queue…").onClick(openQueue)),
    };
  });
}

/** Says that something was not printed: it is in no queue any more. */
export function tellNotPrinted({ title, printer }: PrintJob): void {
  notify(`“${plainName(title)}” was not printed.`, { title: plainName(printer) });
}

/** Says that another program's document was not printed, and why. */
export function tellFailedPrint(title: string, why: string): void {
  notify(`“${plainName(title)}” was not printed. ${plainName(why)}`, { title: "Print" });
}
