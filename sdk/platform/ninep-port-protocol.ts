// Shared wire protocol for direct worker-to-worker 9P2000.L MessagePort
// channels between a Linux kernel worker and `ninep-root-worker.ts` (#2562).
//
// Placed in `sdk/platform/` (zero dependencies) so both `sdk/platform/vendors/`
// (e.g. unkernel engine worker) and `sdk/lib/linux/internal/` (9P root worker)
// share one authoritative, type-safe message contract.

export type NinePPortCacheMode = "loose" | "none";

export interface NinePRootPortAttachConfig {
  /** Mount tag advertised for diagnostics and routing (e.g. `"linuxroot"`, `"nixstore"`). */
  readonly mountTag: string;
  /** Guest-root-relative aname prefix anchored on this port (e.g. `"/"`, `"/nix/store/aarch64-linux"`). */
  readonly aname: string;
  /** Coherence mode for this mount (`"none"` for `/` & `/home`, `"loose"` for `/nix/store`). */
  readonly cacheMode: NinePPortCacheMode;
  /** Whether mutating 9P operations on this port return EROFS (true for `/nix/store`). */
  readonly readOnly?: boolean;
  /** Optional explicit 9P connection ID; allocated automatically if omitted. */
  readonly cid?: number;
}

export type NinePRootPortRequest =
  | {
      readonly id: number;
      readonly op: "frame";
      readonly data: ArrayBuffer;
    }
  | {
      readonly id: number;
      readonly op: "info";
    }
  | {
      readonly id: number;
      readonly op: "invalidate";
      readonly path?: string;
    }
  | {
      readonly id: number;
      readonly op: "close";
    };

export type NinePRootPortReply =
  | {
      readonly id: number;
      readonly op: "frame";
      readonly ok: true;
      readonly data: ArrayBuffer;
    }
  | {
      readonly id: number;
      readonly op: "info";
      readonly ok: true;
      readonly cid: number;
      readonly msize: number;
      readonly mountTag: string;
      readonly aname: string;
      readonly cacheMode: NinePPortCacheMode;
      readonly readOnly: boolean;
    }
  | {
      readonly id: number;
      readonly op: "invalidate" | "close";
      readonly ok: true;
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };
