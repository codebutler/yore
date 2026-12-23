// What the desktop tells a running wallpaper or screen saver, a line of JSON
// each on its standard input: what stands on the desktop, and where the
// pointer is on all of it. (Keys pressed on the bare desktop come as any
// program's do, over Wayland.) The program answers nothing: it draws, and one that ends says so
// by ending. The end of its input is the end of the desktop, and of it.
import type { DesktopPointerSample } from "../../../../sdk/platform/input-contract.ts";
import type { DesktopObstacleKind } from "../../../../sdk/platform/desktop-obstacles.ts";

/** An edge the taskbar takes room at, and how much. */
export interface Taken {
  readonly edge: string;
  readonly size: number;
}

export type DesktopFeed =
  | {
      readonly type: "desktop";
      /** Each: which it is, its kind, then left, top, right and bottom. */
      readonly standing: readonly (readonly [
        string,
        DesktopObstacleKind,
        number,
        number,
        number,
        number,
      ])[];
      readonly taken: readonly Taken[];
    }
  | {
      readonly type: "pointer";
      readonly sample: DesktopPointerSample;
      readonly dx: number;
      readonly dy: number;
    };

export const feedLine = (feed: DesktopFeed): string => `${JSON.stringify(feed)}\n`;

/** Takes the input as it arrives and gives each whole message. One that is
 *  not JSON is dropped: only the desktop writes here. */
export function feedReader(heard: (feed: DesktopFeed) => void): (chunk: string) => void {
  let rest = "";
  return (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      let feed: DesktopFeed;
      try {
        feed = JSON.parse(line) as DesktopFeed;
      } catch {
        continue;
      }
      heard(feed);
    }
  };
}
