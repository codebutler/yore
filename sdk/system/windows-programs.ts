// Windows programs in the system's own Wine, for Berrrywine: where a computer
// has it (Linux), the app starts them there and its own engine is not used.
// TypeScript only: not a Wren service.
import { windowsProgramsHost, type WindowsProgramsHost } from "../platform/windows-programs.ts";

export type {
  WindowsCode,
  WindowsMenuProgram,
  WindowsPlace,
  WindowsProgramsHost,
  WindowsReach,
  WindowsSetup,
  WindowsStart,
} from "../platform/windows-programs.ts";

/** Null: programs run in the app's own engine. */
export function systemWine(): WindowsProgramsHost | null {
  return windowsProgramsHost();
}
