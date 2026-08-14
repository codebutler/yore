import { registerService, type TcpConn } from "../../vnet/services.ts";

export const IRC_PORT = 6667;
export const OSCAR_PORT = 5190;

type GatewayProtocol = "irc" | "oscar";
type GatewayHandler = (socket: TcpConn, port: number, protocol: GatewayProtocol) => void;

const gatewayListens = new Map<number, { unregister: () => void }>();

function listenGateway(
  port: number,
  protocol: GatewayProtocol,
  label: string,
  onConnection: GatewayHandler,
): void {
  if (gatewayListens.has(port)) return;
  try {
    const handle = registerService({
      port,
      label,
      onConnection(socket) {
        onConnection(socket, port, protocol);
      },
    });
    gatewayListens.set(port, handle);
  } catch (err) {
    console.warn("[buzz-proxy] listen failed", label, port, err);
  }
}

export function ensureGatewayBuzzListen(onConnection: GatewayHandler): void {
  listenGateway(IRC_PORT, "irc", "Buzz IRC", onConnection);
  listenGateway(OSCAR_PORT, "oscar", "Buzz AIM/OSCAR", onConnection);
}

export function resetGatewayBuzzListenForTests(): void {
  for (const handle of gatewayListens.values()) {
    try {
      handle.unregister();
    } catch {
      /* already dropped */
    }
  }
  gatewayListens.clear();
}
