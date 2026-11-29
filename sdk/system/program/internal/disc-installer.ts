/** Package installation is supplied by the desktop that runs a program. */
export interface ProgramDiscInstaller {
  ensure(id: string): Promise<string>;
}

let current: ProgramDiscInstaller | null = null;

export function hasProgramDiscInstaller(): boolean {
  return current !== null;
}

export function bindProgramDiscInstaller(installer: ProgramDiscInstaller): () => void {
  if (current) throw new Error("Program disc installer is already bound");
  current = installer;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === installer) current = null;
  };
}

export async function ensureProgramDisc(id: string): Promise<string> {
  if (!current) throw new Error("unavailable: disc package installation in this realm");
  return current.ensure(id);
}
