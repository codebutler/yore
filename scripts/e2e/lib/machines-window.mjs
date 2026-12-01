/** @import { Page } from "playwright" */

/** Machines names each VM window after its stored instance ID.
 * @param {Page} page */
export function vmWindow(page) {
  return page.locator('.yore-window[app="machines"][name^="machines:"]');
}

/** Only the guest framebuffer captures input. Toolbar icons are also canvases.
 * @param {Page} page
 * @param {number} timeout */
export async function waitForGuestCanvas(page, timeout) {
  const vm = vmWindow(page);
  const canvas = vm.locator("canvas[data-capture-input]");
  await canvas.waitFor({ timeout });
  await vm.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("Missing VM window");
    window.__vmWin = element;
  });
  await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error("Missing guest framebuffer");
    window.__vmCanvas = element;
  });
  return canvas;
}
