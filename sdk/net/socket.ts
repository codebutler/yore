// Sockets on the virtual network, as a program opens them: an outbound TCP or
// UDP connection from pc's address, or a listening service on it. The stack
// that carries them is the vnet service (sdk/system/vnet.ts — adapters, routes,
// DNS, the WAN uplink); this module is the library a program creates sockets
// through, so a program never imports the stack for a connection.
//
// For now it re-exports the stack's own implementations unchanged; G6b gives
// sockets their Wren shape here. System services that run inside the stack
// (shell-server, guest-ctl, the 9P server, the kernel's WASI net backend) keep
// importing sdk/system/vnet/internal directly: a service does not depend on a library above it.
//
// Tree reorganization: this file becomes sdk/net/socket.ts (plan § 4.1 (8)).

export { hostConnect, hostUdpConnect } from "../sdk/system/vnet.ts";
export { registerService, registerUdpService } from "../sdk/system/vnet/internal/services.ts";
export type { HostSocket } from "../sdk/system/vnet/internal/host-socket.ts";
