// Re-export the shared pure 9P2000.L wire codec from sdk/platform so both
// sdk/platform (engine worker 9P port transport) and sdk/lib (worker-side 9P
// root server) share one authoritative implementation without violating the
// layer-direction gate.

export * from "../../../platform/ninep-protocol.ts";
