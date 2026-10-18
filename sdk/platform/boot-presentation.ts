export interface BootCurtain {
  readonly kind: "boot-curtain";
}
export interface BootPresentation {
  mountBootCurtain(): BootCurtain;
  mountEnteringBootCurtain(): BootCurtain;
  dismissBootCurtain(curtain: BootCurtain): void;
  setBootCurtainReadout(
    curtain: BootCurtain,
    readout: { label: string; fraction: number } | null,
  ): void;
}
let selected: BootPresentation | null = null;
let fallback: BootPresentation | null = null;
const owners = new WeakMap<BootCurtain, BootPresentation>();
export function bindBootPresentation(host: BootPresentation): () => void {
  if (selected) throw new Error("Boot presentation already bound");
  selected = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selected === host) selected = null;
  };
}

/** Browser boot provides its DOM curtain until a selected renderer takes over. */
export function bindFallbackBootPresentation(host: BootPresentation): () => void {
  if (fallback) throw new Error("Fallback boot presentation already bound");
  fallback = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (fallback === host) fallback = null;
  };
}

function mount(entering: boolean): BootCurtain {
  const owner = selected ?? fallback;
  if (!owner) throw new Error("Boot presentation host is not bound");
  const curtain = entering ? owner.mountEnteringBootCurtain() : owner.mountBootCurtain();
  owners.set(curtain, owner);
  return curtain;
}
export const mountBootCurtain = (): BootCurtain => mount(false);
export const mountEnteringBootCurtain = (): BootCurtain => mount(true);
export function dismissBootCurtain(curtain: BootCurtain): void {
  const owner = owners.get(curtain);
  owners.delete(curtain);
  owner?.dismissBootCurtain(curtain);
}
export function setBootCurtainReadout(
  curtain: BootCurtain,
  readout: { label: string; fraction: number } | null,
): void {
  owners.get(curtain)?.setBootCurtainReadout(curtain, readout);
}
