// Browser document realization. These operations accept semantic values only.
import type { ControlBounds } from "../../display.ts";

export function markMobileDocument(): void {
  document.documentElement.classList.add("mobile");
}
export function setDocumentSaverState(active: boolean): void {
  document.body.classList.toggle("saver-active", active);
}
export function documentHasModalLayer(): boolean {
  return !!document.querySelector(".yore-dialog, .yore-modal-host, .yore-dialog-sheet-dim");
}
export function documentControlBounds(id: string): ControlBounds | null {
  const element = document.getElementById(id);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}
