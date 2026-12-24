import { afterEach, expect, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { Widget } from "../../sdk/gui/toolkit.ts";
import type { DesktopRect } from "../../sdk/platform/desktop-area.ts";
import { installScreens } from "../../sdk/platform/screens.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { desktopPictureProp } from "../../sdk/system/appearance/internal/desktop-picture.ts";
import { createDesktopBackground } from "./blueprint.ts";
import { createVignette } from "./vignette.ts";

const wide = { left: 0, top: 0, width: 1440, height: 900 };
const short = { left: 1440, top: 100, width: 1024, height: 768 };

const releases: (() => void)[] = [];
afterEach(() => {
  while (releases.length) releases.pop()?.();
});

/** `create`'s layer on these screens: where each of its parts is. */
function layer(
  create: (environment: UiEnvironment) => { dispose(): void },
  first: readonly DesktopRect[],
) {
  let screens = first;
  const heard = new Set<() => void>();
  releases.push(
    installScreens({
      read: () => screens,
      subscribe(listener) {
        heard.add(listener);
        return () => heard.delete(listener);
      },
    }),
  );
  const { environment } = recordingEnvironment(2464);
  const roots: Widget[] = [];
  const mount = environment.mount.bind(environment);
  environment.mount = (root, options) => {
    roots.push(root as Widget);
    return mount(root, options);
  };
  const made = create(environment);
  releases.push(() => {
    made.dispose();
    environment.dispose();
  });
  return {
    parts: () =>
      (roots[0]?.childNodes ?? []).map(({ state }) => {
        const { left, top, width, height } = state.layout;
        const [x, y, w, h] = [left, top, width, height].map((length) =>
          typeof length === "object" && "value" in length ? length.value : length,
        );
        return { left: x, top: y, width: w, height: h };
      }),
    setScreens(next: readonly DesktopRect[]) {
      screens = next;
      for (const listener of heard) listener();
    },
  };
}

test("each screen darkens toward its own edges", () => {
  const { parts, setScreens } = layer(createVignette, [wide, short]);
  expect(parts()).toEqual([wide, short]);
  setScreens([wide, short, { ...short }]);
  expect(parts()).toEqual([wide, short]);
  setScreens([short]);
  expect(parts()).toHaveLength(1);
});

test("a desktop picture is fitted to each screen", () => {
  const before = desktopPictureProp.get();
  releases.push(() => {
    desktopPictureProp.set(before);
  });
  const { parts, setScreens } = layer(createDesktopBackground, [wide, short]);
  desktopPictureProp.set({ path: "/System/Pictures/Neptune.webp", fit: "fill" });
  expect(parts()).toEqual([wide, short]);
  setScreens([short, wide]);
  expect(parts()).toEqual([short, wide]);
  // Alone it covers the desktop.
  setScreens([wide]);
  expect(parts()).toEqual([{ left: 0, top: 0, width: 2464, height: 240 }]);
});
