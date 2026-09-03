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

export function setLeadingText(element: HTMLElement, text: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = text;
  else element.insertBefore(document.createTextNode(text), first);
}

export function leadingText(element: HTMLElement): string {
  const first = element.firstChild;
  return first?.nodeType === Node.TEXT_NODE ? (first.nodeValue ?? "") : "";
}

export function selectLeadingText(element: HTMLElement): void {
  const first = element.firstChild;
  if (first?.nodeType !== Node.TEXT_NODE) return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(first);
  selection.removeAllRanges();
  selection.addRange(range);
}
