// Installing disc packages for a program (`Program.disc`, sdk/system/program.ts)
// through the same Setup, verification, storage and mount path ensureDisc
// takes: a packaged app carries Setup as a companion when its manifest
// declares packages (build-app.ts `companionApps`).
import { bindSeam } from "../../seams.ts";
import {
  bindProgramDiscInstaller,
  hasProgramDiscInstaller,
} from "../../../../sdk/system/program/internal/disc-installer.ts";
import { packageDiscInstaller } from "../../../../sdk/system/packages/internal/program-disc-installer.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindDiscInstaller: SingleAppBinding = () =>
  bindSeam("bindProgramDiscInstaller", () =>
    // The same installer a realm's host may have bound already (the test
    // preload's); it keeps that binding, as the Bun desktop does.
    hasProgramDiscInstaller() ? () => {} : bindProgramDiscInstaller(packageDiscInstaller),
  );
export default bindDiscInstaller;
