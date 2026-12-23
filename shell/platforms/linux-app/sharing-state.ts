// What `yore-netd` says of what this computer serves its neighbors
// (../linux-netd/sharing.ts), to the programs that show it (sharing-service.ts).
import type { RecentClient } from "../../../sdk/system/sharing/internal/activity.ts";
import type { SessionInfo } from "../../../sdk/system/shell-server/internal/types.ts";
import type { RequestEntry } from "../../../sdk/system/web/request-log.ts";
import type { PeerPolicyState } from "../../../sdk/system/yorenet/internal/peer-policy.ts";

export const SHARING_SERVICE = "Sharing";

export interface SharingServiceState {
  /** Whether neighbors see the shared folders. */
  readonly files: boolean;
  readonly web: {
    readonly total: number;
    readonly last: RequestEntry | null;
    readonly peerCount: number;
    readonly log: RequestEntry[];
    /** Another number whenever a page kept something in the site's store. */
    readonly kept: number;
  };
  readonly recent: readonly RecentClient[];
  readonly shell: PeerPolicyState & { readonly sessions: readonly SessionInfo[] };
}
