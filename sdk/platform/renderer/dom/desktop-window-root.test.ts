import { expect, test } from "bun:test";
import type { Window } from "../../../gui/toolkit.ts";
import type { UiEnvironment } from "../../ui-environment.ts";
import { modalHostElement, ModalHost } from "./dialog-host.ts";
import { createDomWindowRoot } from "./desktop-window-root.ts";

// The windows of a desktop with the compositor are drawn into the screen's
// canvas, and every popup lies over that canvas. A question about permission
// put there is covered by a program's menu, whatever its own z is.

class FakeElement {
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  className = "";
  append(...children: FakeElement[]): void {
    this.children.push(...children);
  }
  remove(): void {}
}

const DESKTOP = {};

/** Where a window is put: the target its mount was given. */
async function placeOf(
  win: Window,
  asks: readonly Window[],
  manifest?: { readonly modal?: boolean; readonly sheet?: Window | null },
  root = rootFor(asks),
): Promise<unknown> {
  await root.mountWindow(win, manifest).catch(() => {});
  return places.get(win);
}

const places = new Map<Window, unknown>();
const fakeWindow = () => ({ own: () => {} }) as unknown as Window;

function rootFor(asks: readonly Window[]) {
  return createDomWindowRoot(
    { disposed: false, services: { preferences: {} } } as unknown as UiEnvironment,
    {
      desktopRoot: () => DESKTOP,
      isQuestion: (win: Window) => asks.includes(win),
      policy: { detach: () => {} },
      mount: (win: Window, _renderer: unknown, target: unknown) => {
        places.set(win, target);
        throw new Error("placed: the rest of the mount is not this test's");
      },
    } as unknown as Parameters<typeof createDomWindowRoot>[1],
  );
}

/** Its element in the page, for a place beside the popups. */
function elementOf(place: unknown): FakeElement {
  if (!(place instanceof ModalHost)) throw new Error("expected a place of its own in the page");
  return modalHostElement(place) as unknown as FakeElement;
}

test("a question goes beside the popups, where its own layer counts", async () => {
  await import("./dom-renderer.ts");
  const globals = globalThis as unknown as Record<string, unknown>;
  const before = globals.document;
  const body = new FakeElement();
  globals.document = { body, createElement: () => new FakeElement() };
  try {
    const ordinary = fakeWindow();
    expect(await placeOf(ordinary, [])).toBe(DESKTOP);

    const floating = fakeWindow();
    const sheet = fakeWindow();
    const modal = fakeWindow();
    const asks = [floating, sheet, modal];
    const root = rootFor(asks);
    const hosts = [
      elementOf(await placeOf(floating, asks, undefined, root)),
      elementOf(await placeOf(sheet, asks, { sheet: ordinary }, root)),
      elementOf(await placeOf(modal, asks, { modal: true }, root)),
    ];
    for (const host of hosts) {
      expect(body.children).toContain(host);
      // Neither a z nor `fixed`: either would make the question lie as high as
      // its host and no higher.
      expect(host.style.zIndex).toBeUndefined();
      expect(host.style.position).not.toBe("fixed");
    }

    // What hangs from a question goes with it.
    const child = fakeWindow();
    expect(elementOf(await placeOf(child, asks, { sheet: floating }, root))).toBe(
      hosts[0] as FakeElement,
    );
  } finally {
    if (before === undefined) Reflect.deleteProperty(globals, "document");
    else globals.document = before;
  }
});
