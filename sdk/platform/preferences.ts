import type { UiEnvironmentServices } from "./ui-environment.ts";
import type { AccentId } from "./theme-palette.ts";
import { DEFAULT_TEXT_CARET_STYLE } from "./renderer/text-caret.ts";

export type AppearancePreferences = {
  read(): ReturnType<UiEnvironmentServices["preferences"]["read"]> & { readonly accent: AccentId };
  subscribe(listener: () => void): () => void;
};
let current: AppearancePreferences | null = null;
export function preferences(): AppearancePreferences {
  if (!current) throw new Error("Appearance preferences are not bound");
  return current;
}
export function bindPreferences(value: AppearancePreferences): () => void {
  if (current) throw new Error("Appearance preferences are already bound");
  current = value;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === value) current = null;
  };
}
export function prefersDarkMode(): boolean {
  return preferences().read().colorScheme === "dark";
}
export function prefersReducedMotion(): boolean {
  return preferences().read().reducedMotion;
}
export function textCaretStyle() {
  return preferences().read().textCaretStyle ?? DEFAULT_TEXT_CARET_STYLE;
}
export function onTextCaretStyleChange(handler: () => void): () => void {
  return preferences().subscribe(handler);
}
export function onColorSchemeChange(handler: () => void): () => void {
  return preferences().subscribe(handler);
}
export function onAccentChange(handler: () => void): () => void {
  return preferences().subscribe(handler);
}
