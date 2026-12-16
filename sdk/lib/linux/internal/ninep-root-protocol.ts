// Message protocol between a caller (or kernel worker) and the dedicated
// worker-side 9P2000.L Linux root server (#2562).

import type {
  NinePPortCacheMode,
  NinePRootPortAttachConfig,
  NinePRootPortReply,
  NinePRootPortRequest,
} from "../../../platform/ninep-port-protocol.ts";
import type { LinuxRootCachePolicy, LinuxRootFsMetrics } from "./linux-root-fs.ts";
import type { NinePRootServerStats } from "./ninep-root-server.ts";
import type {
  NixStoreMaterializerConfig,
  NixStoreMaterializerMetrics,
} from "./nix-store-materializer.ts";

export type {
  NinePPortCacheMode,
  NinePRootPortAttachConfig,
  NinePRootPortReply,
  NinePRootPortRequest,
};

export type NinePRootWorkerRequest =
  | {
      readonly id: number;
      readonly op: "init";
      readonly rootSubPath?: string;
      readonly cachePolicy?: LinuxRootCachePolicy;
      readonly maxMsize?: number;
      readonly nixStore?: NixStoreMaterializerConfig;
    }
  | {
      readonly id: number;
      readonly op: "frame";
      readonly cid?: number;
      readonly data: ArrayBuffer;
    }
  | {
      readonly id: number;
      readonly op: "attachPort";
      readonly port: MessagePort;
      readonly config: NinePRootPortAttachConfig;
    }
  | {
      readonly id: number;
      readonly op: "configureNixStore";
      readonly config: NixStoreMaterializerConfig | null;
    }
  | {
      readonly id: number;
      readonly op: "setCachePolicy";
      readonly cachePolicy: LinuxRootCachePolicy;
    }
  | {
      readonly id: number;
      readonly op: "invalidate";
      readonly path?: string;
    }
  | {
      readonly id: number;
      readonly op: "purge";
      readonly subPath: string;
      readonly deleteRoot?: boolean;
      readonly preserveNames?: readonly string[];
    }
  | {
      readonly id: number;
      readonly op: "stats";
    }
  | {
      readonly id: number;
      readonly op: "dispose";
    };

export type NinePRootWorkerReply =
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: "init";
      readonly msize: number;
      readonly cachePolicy: LinuxRootCachePolicy;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: "frame";
      readonly data: ArrayBuffer;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: "attachPort";
      readonly cid: number;
      readonly msize: number;
      readonly mountTag: string;
      readonly aname: string;
      readonly cacheMode: NinePPortCacheMode;
      readonly readOnly: boolean;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: "configureNixStore" | "setCachePolicy" | "invalidate" | "purge" | "dispose";
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: "stats";
      readonly server: NinePRootServerStats;
      readonly fs: LinuxRootFsMetrics;
      readonly nixStore?: NixStoreMaterializerMetrics;
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };
