// Temporary space at the top of the desktop icon grid. Owners acquire an
// inset while a desktop card is visible and release it when the card closes.
// This changes icon presentation only; window work areas and saved icon
// positions keep their normal desktop coordinates.

const insets = new Map<object, number>();
const listeners = new Set<() => void>();

export function desktopIconTopInset(): number {
  return Math.max(0, ...insets.values());
}

export function insetDesktopIconArea<T extends { top: number; height: number }>(
  area: T,
  requested = desktopIconTopInset(),
): T {
  const inset = Math.min(requested, Math.max(0, area.height - 160));
  return { ...area, top: area.top + inset, height: area.height - inset };
}

export function onDesktopIconAreaChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reserveDesktopIconTop(height: number): () => void {
  if (!Number.isFinite(height) || height < 0) throw new Error("Invalid desktop icon inset");
  const previous = desktopIconTopInset();
  const owner = {};
  insets.set(owner, height);
  if (desktopIconTopInset() !== previous) for (const listener of listeners) listener();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const before = desktopIconTopInset();
    insets.delete(owner);
    if (desktopIconTopInset() !== before) for (const listener of listeners) listener();
  };
}
