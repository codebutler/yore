import { peerPolicy } from "../../yorenet/internal/peer-policy.ts";

/** Who may open a remote shell ("shell") without being asked, and who is
 *  refused without being asked. */
export const access = peerPolicy("yore.shellServer.access");
