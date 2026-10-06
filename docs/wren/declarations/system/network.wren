// import "system/network" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record NetworkConfigChanges {
  gatewayCidr as String or Null
  gatewayCidr6 as String or Null
  dhcpServerEnabled as Bool or Null
  routerAdvertisementsEnabled as Bool or Null
  dhcpStart as String or Null
  dhcpEnd as String or Null
  dnsServers as List(of String) or Null
  dnsRecords as List(of DnsRecord) or Null
}

// The desktop's virtual network: its TCP/IP settings and whether it reaches
// the Internet.
class Network {
  // Whether the virtual network is up.
  static enabled() as Bool

  // Brings the virtual network up or down (remembered across restarts).
  static setEnabled(on as Bool)

  // The network's TCP/IP settings now.
  static config() as NetworkConfig

  // What would be wrong with the settings after `changes` ("DHCP range must
  // not include the gateway"), or null when they would work.
  static checkConfig(changes as NetworkConfigChanges) as String or Null

  // Changes the TCP/IP settings (what `changes` leaves out stays; a running
  // network restarts on them); answers what was wrong, or null when saved.
  static setConfig(changes as NetworkConfigChanges) as String or Null

  // Whether the network reaches the Internet now, and through which relay.
  static internet() as InternetSettings

  // The relays the network can reach the Internet through.
  static internetProviders() as List(of InternetProvider)

  // Turns the Internet uplink on or off through `provider` (default: the one
  // chosen now); answers what went wrong, or null.
  static setInternet(on as Bool) as String or Null

  // Turns the Internet uplink on or off through `provider` (default: the one
  // chosen now); answers what went wrong, or null.
  static setInternet(on as Bool, provider as String) as String or Null
}

// The network's TCP/IP settings.
class NetworkConfig {
  // The gateway's address and subnet, as CIDR ("10.0.2.1/24").
  gatewayCidr as String

  // The IPv6 gateway's CIDR, or "auto" (derived from this desktop's key).
  gatewayCidr6 as String

  // Whether the gateway hands out IPv4 addresses (DHCP).
  dhcpServerEnabled as Bool

  // Whether the gateway announces the IPv6 prefix (router advertisements).
  routerAdvertisementsEnabled as Bool

  // The first address DHCP hands out.
  dhcpStart as String

  // The last address DHCP hands out.
  dhcpEnd as String

  // The DNS servers DHCP tells guests to use.
  dnsServers as List(of String)

  // Names the network's DNS answers itself.
  dnsRecords as List(of DnsRecord)
}

// Whether the network reaches the Internet, and through which relay.
class InternetSettings {
  // Whether the uplink is on.
  enabled as Bool

  // The relay's id (one of `internetProviders()`).
  provider as String
}

// A relay the network can reach the Internet through.
class InternetProvider {
  // Its id.
  id as String

  // Its name.
  label as String

  // Whether it carries UDP: "yes", "no" or "unknown" (without it, QUIC/UDP
  // guest apps fail).
  udp as String

  // Whether it needs a sign-in token (set one in Settings ▸ Network).
  requiresAuth as Bool
}

// A name the network's DNS answers with a fixed address.
class DnsRecord {
  // The name.
  name as String

  // Its IPv4 address.
  ip as String
}
