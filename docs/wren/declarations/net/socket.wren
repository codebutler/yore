// import "net/socket" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ListenOptions {
  label as String or Null
}

// TCP and UDP on the desktop's virtual network: connect out to a host, or
// listen on a port.
class Socket {
  // Connects to `host` (a name or an address) on TCP `port`.
  static connect(host as String, port as Int) as Connection

  // Opens a UDP connection to `host`:`port`: each `send` is one datagram, and
  // each datagram back is one `onData`.
  static connectUdp(host as String, port as Int) as Connection

  // Listens on TCP `port` of this desktop's address, for this computer and
  // its guests; other computers on YoreNet cannot connect.
  static listen(port as Int) as Listener

  // Listens on TCP `port` of this desktop's address, for this computer and
  // its guests; other computers on YoreNet cannot connect.
  static listen(port as Int, options as ListenOptions) as Listener

  // Listens on UDP `port` of this desktop's address, for this computer and
  // its guests; other computers on YoreNet cannot reach it.
  static listenUdp(port as Int) as UdpListener

  // Listens on UDP `port` of this desktop's address, for this computer and
  // its guests; other computers on YoreNet cannot reach it.
  static listenUdp(port as Int, options as ListenOptions) as UdpListener
}

// A TCP connection (or a UDP one to a single host): send bytes, hear what
// arrives, close it.
class Connection {
  // Whether it is still open.
  open as Bool // read-only

  // Sends `bytes` (nothing once it is closed).
  send(bytes as Bytes)

  // Closes it; `onClose` hears it once.
  close()

  // Bytes arrived.
  onData(fn as Fn(SocketData))

  // It closed: this side, the other side, or an error.
  onClose(fn as Fn(SocketClose))
}

// A TCP port this program listens on: each client that connects is a
// `Connection`.
class Listener {
  // The port.
  port as Int // read-only

  // Whether it still listens.
  listening as Bool // read-only

  // Stops listening (connections already made stay open).
  close()

  // A client connected.
  onConnection(fn as Fn(SocketAccept))
}

// A UDP port this program listens on: hear datagrams and answer them.
class UdpListener {
  // The port.
  port as Int // read-only

  // Whether it still listens.
  listening as Bool // read-only

  // Sends `bytes` to `host`:`port` from this port.
  send(host as String, port as Int, bytes as Bytes)

  // Stops listening.
  close()

  // A datagram arrived.
  onDatagram(fn as Fn(Datagram))
}

// Bytes that arrived on a connection.
class SocketData(of T as Connection) {
  // The bytes.
  bytes as Bytes

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A connection closed.
class SocketClose(of T as Connection) {
  // Whether it closed because of an error rather than an orderly end.
  error as Bool

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A client connected to a listener.
class SocketAccept(of T as Listener) {
  // The new connection to it.
  connection as Connection

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// A datagram that arrived on a UDP listener.
class Datagram(of T as UdpListener) {
  // The sender's address.
  host as String

  // The sender's port.
  port as Int

  // The datagram's bytes.
  bytes as Bytes

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
