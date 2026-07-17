// Execute a button link. Task 4 wires card/rel; Task 8 adds url/file.

import { PresentWin } from "./present.ts";
import type { SlideLink } from "./slide-window.ts";

export async function executeLink(win: PresentWin, link: SlideLink) {
  if (!link) return;
  const { stack } = win._instance;
  if (link.kind === "card") {
    win._instance.goto(link.index);
    return;
  }
  if (!stack) return;
  if (link.kind === "rel") {
    const i = stack.current;
    const target =
      link.dir === "next"
        ? Math.min(i + 1, stack.cards.length - 1)
        : link.dir === "prev"
          ? Math.max(i - 1, 0)
          : link.dir === "first"
            ? 0
            : link.dir === "last"
              ? stack.cards.length - 1
              : i;
    win._instance.goto(target);
    return;
  }
  if (link.kind === "script") {
    const { runScript } = await import("./script.ts");
    await runScript(link.src, {
      go: (i: number) => win._instance.goto(i),
      count: stack.cards.length,
      current: () => win._instance.stack?.current ?? 0,
    });
    return;
  }
  if (link.kind === "url" && link.url) {
    const { dispatchUrl } = await import("../../url-schemes.ts");
    dispatchUrl(link.url);
    return;
  }
  if (link.kind === "file" && link.path) {
    const { stat } = await import("../../vfs/index.ts");
    const { openEntry } = await import("../../file-opener.ts");
    const entry = await stat(link.path);
    if (entry) openEntry(entry);
  }
}
