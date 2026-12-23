// The other programs' own icons, for the Start menu, the taskbar and Quick
// Launch: read from the icon theme once each, a few at a time.
import type { DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { FAR, type IconTheme } from "../../../sdk/platform/native/linux/icon-theme.ts";
import type { NamedIcons } from "./named-icons.ts";
import type { CanvasPixels } from "../../../sdk/gui/toolkit.ts";
import { setAppPicture } from "../../../sdk/system/icons.ts";

/** Big enough for the taskbar on a sharp screen. */
const SIZE = 48;

export function createProgramIcons(options: {
  readonly icons: Pick<IconTheme, "find">;
  /** Reads those that are far. */
  readonly named: NamedIcons;
  readonly decode: (bytes: Uint8Array, size: number) => Promise<CanvasPixels>;
  readonly read: (path: string) => Promise<Uint8Array>;
}) {
  /** What each program's picture was read from. */
  const shown = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();
  let disposed = false;
  const wanted = (id: string, path: string) => !disposed && shown.get(id) === path;
  const load = async (id: string, path: string) => {
    if (!wanted(id, path)) return;
    try {
      const pixels = await options.decode(await options.read(path), SIZE);
      if (wanted(id, path)) setAppPicture(id, { pixels });
    } catch (error) {
      console.warn(`[linux-desktop] ${id}'s icon ${path} cannot be shown:`, String(error));
    }
  };
  /** The icons that are far and did not come, by their programs. */
  const missing = new Map<string, string>();
  const loadAside = async (id: string, icon: string) => {
    try {
      const found = await options.named.read(id, icon, SIZE);
      const pixels = found && (await options.decode(found.bytes, SIZE));
      if (!wanted(id, icon)) return;
      if (pixels) setAppPicture(id, { pixels });
      else missing.set(id, icon);
    } catch (error) {
      console.warn(`[linux-desktop] ${id}'s icon ${icon} cannot be shown:`, String(error));
    }
  };
  return {
    /** Program `id` starts: an icon of its that did not come is asked for
     *  again. */
    starting(id: string) {
      const icon = missing.get(id);
      if (icon === undefined) return;
      missing.delete(id);
      options.named.forget(id);
      if (wanted(id, icon)) void loadAside(id, icon);
    },
    /** The programs there are now. */
    update(programs: ReadonlyMap<string, DesktopEntry>) {
      for (const id of shown.keys())
        if (!programs.has(id)) {
          shown.delete(id);
          missing.delete(id);
          setAppPicture(id, null);
        }
      for (const [id, { icon, extra }] of programs) {
        // Yore's own name a glyph.
        if (!icon || extra["X-Yore-Icon"]) continue;
        const path = options.icons.find(icon, SIZE);
        const source = path === FAR ? icon : path;
        if (!source || shown.get(id) === source) continue;
        shown.set(id, source);
        missing.delete(id);
        if (path === FAR) void loadAside(id, icon);
        else last = last.then(() => load(id, source));
      }
    },
    /** Resolves when all that were asked for are read. */
    settled: () => last,
    dispose() {
      disposed = true;
      for (const id of shown.keys()) setAppPicture(id, null);
      shown.clear();
    },
  };
}
