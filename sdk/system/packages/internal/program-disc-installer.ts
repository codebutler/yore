import type { ProgramDiscInstaller } from "../../program/internal/disc-installer.ts";

/** Full desktops use the existing Setup, verification, storage and mount path. */
export const packageDiscInstaller: ProgramDiscInstaller = {
  async ensure(id) {
    return (await import("../../packages.ts")).ensureDisc(id);
  },
};
