// Execute a button link. Task 4 wires card/rel; Task 8 adds url/file.

import type { SlideLink } from "./slide-types.ts";
import { slideWindowInstanceKey, type SlideWin } from "./slide-window.ts";
import { getWindowInstance } from "../../sdk/system/windows/state.ts";

export async function executeLink(win: SlideWin, link: SlideLink | null | undefined) {
  if (!link) return;
  const entry = getWindowInstance(win, slideWindowInstanceKey);
  if (!entry) return;
  const { stack } = entry;
  if (link.kind === "card") {
    entry.goto(link.index);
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
    entry.goto(target);
    return;
  }
  if (link.kind === "script") {
    const { runScript } = await import("./script.ts");
    await runScript(link.src, {
      go: (i: number) => {
        entry.goto(i);
      },
      parent: () => win,
      count: stack.cards.length,
      current: () => entry.stack?.current ?? 0,
    });
    return;
  }
  if (link.kind === "url" && link.url) {
    const { openLinkUrl } = await import("../../sdk/system/urls.ts");
    await openLinkUrl(link.url);
    return;
  }
  if (link.kind === "file" && link.path) {
    // Shown in Filer, not opened: a stack may be anybody's, and the file a program.
    const { dispatchUrl, fileUrlForPath } = await import("../../sdk/system/urls.ts");
    await dispatchUrl(fileUrlForPath(link.path.trim()));
  }
}
