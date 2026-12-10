// Reusable Phase 2 9P root session manager (#2562).
//
// Coordinates the worker-side `ninep-root-worker.ts` instance, dual dedicated
// worker-to-worker `MessageChannel` ports (`cache=none` for `/` & `/home`,
// `cache=loose` read-only for `/nix/store`), per-architecture `/nix/store`
// layout, lazy NAR materialization, and `rootfstype=9p` + `switch_root`
// command-line generation.

import {
  createNinePPortTransport,
  type NinePPortTransport,
} from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import {
  buildNinePMountPlan,
  buildNinePRootCmdline,
  type BuildNinePRootCmdlineOptions,
  type LinuxGuestArch,
  type NinePMountPlan,
  type NinePTransportKind,
} from "./ninep-boot-plan.ts";
import {
  createNinePRootClient,
  type ConnectedNinePChannel,
  type NinePRootClient,
  type NinePRootClientOptions,
} from "./ninep-root-client.ts";
import type { LinuxEngineChoice } from "./mode.ts";

export interface NinePRootSessionOptions {
  readonly engine: LinuxEngineChoice;
  readonly arch?: LinuxGuestArch;
  readonly transport?: NinePTransportKind;
  readonly perArchStore?: boolean;
  readonly rootSubPath?: string;
  /** Optional standard Nix binary cache URL for lazy `/nix/store` NAR materialization. */
  readonly nixCacheBaseUrl?: string | null;
  readonly trustedPublicKeys?: readonly string[];
  readonly requireSignature?: boolean;
  /** Optional custom `NinePRootClient` factory (for tests). */
  readonly createClient?: (opts: NinePRootClientOptions) => NinePRootClient;
}

export interface NinePRootDualServer {
  readonly rootCid: number;
  readonly nixStoreCid: number;
  handle(reqBytes: Uint8Array, cid?: number): Promise<Uint8Array<ArrayBuffer>>;
  close(): Promise<void>;
}

export interface NinePRootSession {
  readonly plan: NinePMountPlan;
  readonly client: NinePRootClient;
  readonly rootChannel: ConnectedNinePChannel;
  readonly nixStoreChannel: ConnectedNinePChannel;
  buildCmdline(extra?: Omit<BuildNinePRootCmdlineOptions, "plan" | "engine">): string;
  /** Bind the two channel ports to local `NinePPortTransport`s and expose a
   *  `NinePServer`-compatible `{ handle(frame, cid) }` router. Call this ONLY
   *  when not transferring `rootChannel.port`/`nixStoreChannel.port` into
   *  another worker. */
  createDualMountServer(): NinePRootDualServer;
  stats(): ReturnType<NinePRootClient["stats"]>;
  dispose(): Promise<void>;
}

export async function startNinePRootSession(
  options: NinePRootSessionOptions,
): Promise<NinePRootSession> {
  const plan = buildNinePMountPlan({
    engine: options.engine,
    arch: options.arch,
    transport: options.transport,
    perArchStore: options.perArchStore,
    rootSubPath: options.rootSubPath,
  });

  const clientOpts: NinePRootClientOptions = {
    rootSubPath: plan.rootSubPath,
    cachePolicy: plan.cachePolicy,
    maxMsize: Math.max(plan.root.msize, plan.nixStore.msize),
    nixStore: options.nixCacheBaseUrl
      ? {
          cacheBaseUrl: options.nixCacheBaseUrl,
          storeSubPath: plan.nixStore.aname,
          trustedPublicKeys: options.trustedPublicKeys,
          requireSignature: options.requireSignature,
        }
      : undefined,
  };

  const client = options.createClient
    ? options.createClient(clientOpts)
    : createNinePRootClient(clientOpts);

  let rootChannel: ConnectedNinePChannel | null = null;
  let nixStoreChannel: ConnectedNinePChannel | null = null;
  let dualTransports: { root: NinePPortTransport; nixStore: NinePPortTransport } | null = null;

  try {
    await client.init();
    rootChannel = await client.connectChannel({
      mountTag: plan.root.tag,
      aname: plan.root.aname,
      cacheMode: plan.root.cacheMode,
      readOnly: plan.root.readOnly,
      cid: 1,
    });
    nixStoreChannel = await client.connectChannel({
      mountTag: plan.nixStore.tag,
      aname: plan.nixStore.aname,
      cacheMode: plan.nixStore.cacheMode,
      readOnly: plan.nixStore.readOnly,
      cid: 2,
    });
  } catch (error) {
    rootChannel?.port.close();
    nixStoreChannel?.port.close();
    await client.dispose().catch(() => undefined);
    throw error;
  }

  const root = rootChannel;
  const nixStore = nixStoreChannel;

  return {
    plan,
    client,
    rootChannel: root,
    nixStoreChannel: nixStore,
    buildCmdline(extra) {
      return buildNinePRootCmdline({
        ...extra,
        engine: options.engine,
        plan,
      });
    },
    createDualMountServer() {
      if (!dualTransports) {
        dualTransports = {
          root: createNinePPortTransport(root.port),
          nixStore: createNinePPortTransport(nixStore.port),
        };
      }
      const { root: rootTransport, nixStore: nixStoreTransport } = dualTransports;
      return {
        rootCid: root.cid,
        nixStoreCid: nixStore.cid,
        handle(reqBytes, cid = root.cid) {
          const target = cid === nixStore.cid ? nixStoreTransport : rootTransport;
          return target.exchange(reqBytes);
        },
        async close() {
          await Promise.all([
            rootTransport.close().catch(() => undefined),
            nixStoreTransport.close().catch(() => undefined),
          ]);
        },
      };
    },
    stats: () => client.stats(),
    async dispose() {
      if (dualTransports) {
        await Promise.all([
          dualTransports.root.close().catch(() => undefined),
          dualTransports.nixStore.close().catch(() => undefined),
        ]);
        dualTransports = null;
      } else {
        try {
          root.port.close();
        } catch {
          /* already transferred or closed */
        }
        try {
          nixStore.port.close();
        } catch {
          /* already transferred or closed */
        }
      }
      await client.dispose();
    },
  };
}
