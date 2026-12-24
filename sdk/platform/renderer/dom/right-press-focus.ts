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
