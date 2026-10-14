let ready: (() => Promise<void>) | null = null;
export function bindFontsReady(value: () => Promise<void>): () => void {
  if (ready) throw new Error("Font host is already bound");
  ready = value;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (ready === value) ready = null;
  };
}
export async function fontsReady(): Promise<void> {
  if (!ready) throw new Error("Font host is not bound");
  await ready();
}
