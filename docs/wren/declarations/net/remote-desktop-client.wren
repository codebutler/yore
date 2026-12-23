// import "net/remote-desktop-client" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Remote Desktop discovery and viewer controls for Wrench programs. The
// program owns its window chrome; each viewer owns its transport and input.
class RemoteDesktopClient {
  // Parses a host key, npub, or Remote Desktop invite link.
  static resolveRemoteDesktopAddress(value as String) as RemoteDesktopAddress or Null
}

// A shared, verified list of desktops advertising on YoreNet.
class RemoteDesktopDiscovery {
  // A picker that has not yet joined the shared discovery room.
  construct new()

  // Begins watching advertisements; a viewer may outlive this picker.
  start()

  // Stops watching and releases this picker’s directory lease.
  close()

  // Calls back immediately, then on each verified discovery change.
  onHosts(fn as Fn(RemoteDesktopDiscoveryHostsEvent))
}

// One pinned Remote Desktop connection as a Canvas-backed retained widget.
// Add it to any pane, then open a host key, npub, or invite link. It
// discovers the host, asks for approval, displays frames, sends input, and
// disposes the connection when removed.
class RemoteDesktopViewer {
  // An empty viewer; add it to a pane before opening an address.
  construct new()

  // Whether a host frame has arrived.
  hasFrame as Bool // read-only

  // Whether the host has granted input control.
  controlling as Bool // read-only

  // Whether the received image fits the pane.
  fitting as Bool // read-only

  // Whether pointer lock is currently forwarded to this viewer.
  pointerLocked as Bool // read-only

  // How many viewers are currently connected to the host.
  viewerCount as Num // read-only

  // Whether this viewer can push local clipboard text to the host.
  canSendClipboard as Bool // read-only

  // Whether incoming host clipboard sync is enabled on this viewer.
  clipboardSync as Bool // read-only

  // Whether the host permits virtual display resize requests from this
  // viewer.
  canResizeHost as Bool // read-only

  // Whether the host is forwarding desktop audio.
  canStreamAudio as Bool // read-only

  // Whether remote audio playback is unmuted on this viewer.
  audioEnabled as Bool // read-only

  // The retained widget to put in a document pane.
  widget() as Widget

  // Opens one address; returns false for invalid input or an already opened
  // viewer.
  open(address as String) as Bool

  // Requests control, or releases an active grant.
  requestOrReleaseControl()

  // Prompts for a special key or key chord.
  sendKey()

  // Toggles fit and actual-pixel display.
  toggleDisplay()

  // Toggles accepting clipboard updates pushed from the host.
  toggleClipboardSync()

  // Sends this desktop's current clipboard text to the controlled host.
  sendClipboard() as Bool

  // Requests the host virtual display to resize to the given logical pixels.
  requestResize(width as Num, height as Num) as Bool

  // Toggles playing forwarded host desktop audio.
  toggleAudio()

  // Ends the session and asks its tab to close.
  disconnect()

  // Removes the pane and releases its session.
  dispose()

  // Reports connection and frame status, immediately and on change.
  onStatus(fn as Fn(RemoteDesktopViewerStatusEvent))

  // Reports a finished or rejected connection.
  onClose(fn as Fn(RemoteDesktopViewerCloseEvent))

  // Reports toolbar-relevant state changes.
  onChange(fn as Fn(RemoteDesktopViewerChangeEvent))

  // Reports the local Escape route or a revoked control grant.
  onControlLost(fn as Fn(RemoteDesktopViewerControlLostEvent))
}

// A host advertisement formatted for a picker list.
class RemoteDesktopHostItem {
  // The public key used to connect to this desktop.
  key as String

  // The host's advertised display name.
  name as String

  // A short key hint shown alongside the display name, or why this desktop
  // cannot be used: it needs a newer Yore, or did not prove its key.
  detail as String
}

// What a RemoteDesktopDiscovery's Hosts event carries.
class RemoteDesktopDiscoveryHostsEvent(of T as RemoteDesktopDiscovery) {
  // Calls back immediately, then on each verified discovery change.
  hosts as List(of RemoteDesktopHostItem)

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a RemoteDesktopViewer's Status event carries.
class RemoteDesktopViewerStatusEvent(of T as RemoteDesktopViewer) {
  // Reports connection and frame status, immediately and on change.
  text as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a RemoteDesktopViewer's Close event carries.
class RemoteDesktopViewerCloseEvent(of T as RemoteDesktopViewer) {
  // Reports a finished or rejected connection.
  reason as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a RemoteDesktopViewer's Change event carries.
class RemoteDesktopViewerChangeEvent(of T as RemoteDesktopViewer) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a RemoteDesktopViewer's ControlLost event carries.
class RemoteDesktopViewerControlLostEvent(of T as RemoteDesktopViewer) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
