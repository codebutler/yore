// An editor drawn in elements of its own types into one hidden field. A press
// with the right button lands on what is drawn, which takes no focus, so the
// browser's default takes it off the field and typing goes nowhere.

/** A right press anywhere in `area` puts the focus on `field`, or leaves it. */
export function focusOnRightPress(
  area: Pick<EventTarget, "addEventListener">,
  field: { focus(options?: { preventScroll?: boolean }): void },
  signal: AbortSignal,
): void {
  area.addEventListener(
    "mousedown",
    (event) => {
      if ((event as MouseEvent).button !== 2) return;
      event.preventDefault();
      field.focus({ preventScroll: true });
    },
    { signal },
  );
}

/** A press that opens the editor's menu, at its place in the window: the right
 *  button's, or a finger held down, which the browser and
 *  `browser-long-press.ts` tell with a `contextmenu` and no right press. */
export function onContextPress(
  area: Pick<EventTarget, "addEventListener">,
  press: (x: number, y: number) => void,
  signal: AbortSignal,
): void {
  area.addEventListener(
    "pointerdown",
    (event) => {
      const { button, clientX, clientY } = event as PointerEvent;
      if (button === 2) press(clientX, clientY);
    },
    { signal },
  );
  area.addEventListener(
    "contextmenu",
    (event) => {
      const { pointerType, clientX, clientY } = event as PointerEvent;
      if (pointerType === "touch") press(clientX, clientY);
    },
    { signal },
  );
}
