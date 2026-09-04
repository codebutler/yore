import {
  adoptMicroSheet,
  type DelegatedEvent,
  type DelegatedTarget,
  type Dispose,
} from "../../../platform/dom.ts";

export function listen(
  element: HTMLElement,
  event: string,
  handler: (event: Event) => void,
): Dispose {
  element.addEventListener(event, handler);
  return () => element.removeEventListener(event, handler);
}

export function listenDelegated(
  element: HTMLElement,
  event: string,
  handler: (target: DelegatedTarget, event: DelegatedEvent) => void,
  opts?: { capture?: boolean },
): Dispose {
  const listener = (nativeEvent: Event) => {
    const path = nativeEvent.composedPath();
    const mouse = nativeEvent as MouseEvent;
    const target: DelegatedTarget = {
      closest: (selector) =>
        path.some((candidate) => candidate instanceof Element && candidate.matches(selector)),
      dataOf: (selector, key) => {
        const match = path.find(
          (candidate) => candidate instanceof Element && candidate.matches(selector),
        );
        return match instanceof HTMLElement ? (match.dataset[key] ?? null) : null;
      },
    };
    handler(target, {
      x: mouse.clientX,
      y: mouse.clientY,
      shift: mouse.shiftKey,
      alt: mouse.altKey,
      preventDefault: () => nativeEvent.preventDefault(),
      stopPropagation: () => nativeEvent.stopPropagation(),
    });
  };
  const capture = !!opts?.capture;
  element.addEventListener(event, listener, capture);
  return () => element.removeEventListener(event, listener, capture);
}

export function adoptWhenRooted(element: HTMLElement, css: string): Dispose {
  const observer = new ResizeObserver(() => {
    if (adoptMicroSheet(element, css)) observer.disconnect();
  });
  observer.observe(element);
  return () => observer.disconnect();
}
