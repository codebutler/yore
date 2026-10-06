import * as dom from "./renderer/dom/boot-curtain.ts";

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
let current: BootPresentation = dom;
const owners = new WeakMap<BootCurtain, BootPresentation>();
export function bindBootPresentation(host: BootPresentation): () => void {
  if (current !== dom) throw new Error("Boot presentation already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = dom;
  };
}
function mount(entering: boolean): BootCurtain {
  const owner = current;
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
