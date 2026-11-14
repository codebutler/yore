import type { NetworkStack } from "../../vnet.ts";
import type { dhcpServeOptions } from "./config.ts";

export type { NetworkStack };

export interface DnsQuestion {
  name: string;
  type: string;
}

export interface DnsAnswer {
  type: string;
  ip: string;
  ttl: number;
}

export type DnsRequest = (
  question: DnsQuestion,
) => DnsAnswer | undefined | Promise<DnsAnswer | undefined>;

/** The vendored transport API exercised by the real lwIP fixture suites. */
export interface TcpipTestModule {
  createStack: () => Promise<NetworkStack>;
  createDns: (transport: NetworkStack["udp"]) => Promise<{
    serve(options: { host?: string; request: DnsRequest }): Promise<unknown>;
  }>;
  createDhcp: (transport: NetworkStack["udp"]) => Promise<{
    serve(options: ReturnType<typeof dhcpServeOptions>): Promise<unknown>;
  }>;
}

/** Keep the vendor import at the existing beforeAll boundary. */
export async function loadTcpipTestModule(): Promise<TcpipTestModule> {
  const api: unknown = await import("../../../../vendor/tcpip/tcpip.mjs");
  if (
    typeof api !== "object" ||
    api === null ||
    !("createStack" in api) ||
    typeof api.createStack !== "function" ||
    !("createDns" in api) ||
    typeof api.createDns !== "function" ||
    !("createDhcp" in api) ||
    typeof api.createDhcp !== "function"
  )
    throw new Error("Vendored tcpip module is missing its transport factories");
  // These signatures describe the pinned executable module, not arbitrary
  // incoming data. The integration suites exercise the actual stack and wire ABI.
  return api as TcpipTestModule;
}
