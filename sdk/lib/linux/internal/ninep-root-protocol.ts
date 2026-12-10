// Message protocol between a caller (or kernel worker) and the dedicated
// worker-side 9P2000.L Linux root server (#2562).

import type { LinuxRootCachePolicy, LinuxRootFsMetrics } from "./linux-root-fs.ts";
import type { NinePRootServerStats } from "./ninep-root-server.ts";

export type NinePRootWorkerRequest =
  | {
      readonly id: number;
      readonly op: "init";
      readonly rootSubPath?: string;
      readonly cachePolicy?: LinuxRootCachePolicy;
      readonly maxMsize?: number;
    }
  | {
      readonly id: number;
      readonly op: "frame";
      readonly cid?: number;
      readonly data: ArrayBuffer;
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
      readonly op: "setCachePolicy" | "invalidate" | "dispose";
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly op: "stats";
      readonly server: NinePRootServerStats;
      readonly fs: LinuxRootFsMetrics;
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };
