import { DatagramTransport } from '@tcpip/transport';

type DhcpLease = {
    ip: string;
    mac: string;
    expiresAt: number;
};

type DhcpServerOptions = {
    /**
     * Range of IP addresses to lease.
     */
    leaseRange: {
        start: string;
        end: string;
    };
    /**
     * Duration of a lease in seconds.
     */
    leaseDuration?: number;
    /**
     * IP address of the DHCP server.
     */
    serverIdentifier: string;
    /**
     * Subnet mask to assign to clients.
     */
    netmask: string;
    /**
     * IP address of the router to assign to clients.
     */
    router: string;
    /**
     * Hostname to assign to clients
     */
    hostname?: string;
    /**
     * Domain name to assign to clients (e.g. `"example.com"`)
     */
    domainName?: string;
    /**
     * List of DNS search domains (e.g. `["eng.example.com", "example.com"]`)
     */
    searchDomains?: string[];
    /**
     * IP addresses of DNS servers to assign to clients.
     */
    dnsServers?: string[];
};
declare class DhcpServer {
    #private;
    leases: Map<string, DhcpLease>;
    constructor(transport: DatagramTransport, options: DhcpServerOptions);
    listen(): Promise<void>;
}

/**
 * Creates a DHCP server function on top of a datagram transport.
 *
 * @example
 * const stack = await createStack();
 * const { serve } = await createDhcp(stack.udp);
 * const dhcpServer = await serve({ ... });
 */
declare function createDhcp(transport: DatagramTransport): Promise<{
    serve: (options: DhcpServerOptions) => Promise<DhcpServer>;
}>;

export { type DhcpLease, DhcpServer, type DhcpServerOptions, createDhcp };
