// The answer about the network for what a program's widgets load
// (gui/internal/web-access.ts): the one its Http and Socket calls get.

import { WebAccess } from "../../gui/internal/web-access.ts";
import { answersAboutNetwork, type Program } from "../../system/program/internal/program.ts";

const question = () => import("../../system/scripting/internal/program-network.ts");

const accesses = new WeakMap<Program, WebAccess>();

/** Whether a program may use the network, or null for one nobody is asked about. */
export function programWebAccess(program: Program): WebAccess | null {
  if (!answersAboutNetwork(program)) return null;
  let access = accesses.get(program);
  if (!access)
    accesses.set(
      program,
      (access = new WebAccess(
        async () => {
          await (await question()).checkMayUseNetwork(program);
        },
        async () => (await question()).mayUseNetworkUnasked(program),
      )),
    );
  return access;
}
