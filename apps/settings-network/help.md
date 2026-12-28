# TCP/IP

Configure the desktop's self-contained virtual network — this machine is the
LAN router for attached guests (Linux, Machines / v86).

On Yore for Linux this panel is the computer's real network instead:

- **Connections** — each cable and radio, with its address, router and name
  servers. A cable is connected and disconnected here.
- **Chooser…** — turn Wi-Fi on or off there, and join, leave or forget a
  network. The globe in the taskbar's tray leads there too.

The rest of this page is about the virtual network.

## Enabling the network

- The virtual network is enabled by default.
- Use the enable checkbox to turn the virtual network on or off.

## General

- Set this host's static IPv4 address and subnet mask.
- IPv6 is identity-derived: this host's LAN address (`<keyed-prefix>::1`) and
  the `/64` prefix guests SLAAC under. Both fields are read-only.
- Set the DNS servers used to resolve names.

## LAN

Guest addressing and what this router offers on the LAN:

- **DHCP server** — enable the server, set the IPv4 lease range, and see
  current leases (option 3/6/54 point at the gateway).
- **Router Advertisements** — when on, the bridge emits ICMPv6 RAs so guests
  can SLAAC under the IPv6 prefix and install a default route via this gateway.
- **DNS records** — local A records (default `gateway.internal`); unknown
  names forward over the uplink when it's up. Prefer `.internal` (IANA
  private-use) over `.local` (mDNS).
- **Attached ports** — the guest NICs currently on the LAN.

## YoreNet

What a guest can reach on this desktop. **Services** is one row per listener,
with the two addresses it answers on:

- **Gateway** — always present. The router's own address, e.g. `10.0.2.1:80`.
  Addressed by _location_: whatever this machine offers.
- **YoreNet** — present when the owning app is on YoreNet. A keyed address
  (`http://name-<key32>.<key32>.yore.internal/`,
  `irc://name-<key32>.<key32>.buzz.internal:6667`), addressed by _identity_.
  The 64-hex key is split across two labels because it cannot fit one 63-char
  DNS label. The name is display-only; the key identifies the machine — it is
  the same key shown as this desktop's npub in YoreNet settings. Bare hostnames
  without a key do not resolve.

These services are for the Linux and Machines guests on this computer's LAN.
Terminal reaches the site, chat and the shell; Surf's Gecko engine reaches the
site; Wine and Executor programs reach chat, unless you run them without your
files, and never the shell.
Other programs do not reach them: only the ports programs listen on themselves
are open to everything on this computer. Other computers on YoreNet reach only the web addresses (ports 80 and
443), where they get your published site and nothing else.

A dash in the YoreNet column means that service is gateway-only — 9P and /Ctl
register a listener but declare no proxy, so they have no keyed address.
**Copy** takes the keyed address when there is one, else the gateway address.

- **This machine → Identity address (IPv6)** — this PC's keyed `/128`. Surf
  answers here with no DNS name involved at all.

### HTTPS (`*.yore.internal`) & Local CA

Surf also terminates **TLS 1.3** on port **443** for `*.yore.internal` using a
per-profile Root CA (`Yore Local CA`, ECDSA P-256). Leaf certificates are minted
on demand exclusively for `*.yore.internal` SNI hostnames (public domains are
rejected with `unrecognized_name`).

Guests can retrieve the public Root CA certificate via any of:

- **HTTP gateway:** `http://10.0.2.1/.yore/ca.pem` (or `http://yore.internal/.yore/ca.pem`)
- **`/Ctl` bridge (`:1024` or vsock):** `printf 'CAGET 0\n' | nc 10.0.2.1 1024`
- **9P YoreFS mount:** `<mount>/Home/Library/vnet/yore-local-ca.pem`

To trust `Yore Local CA` inside a guest OS:

- **Linux (Debian / Ubuntu / Alpine):**
  ```sh
  curl -fsSL http://10.0.2.1/.yore/ca.pem -o /usr/local/share/ca-certificates/yore-local-ca.crt
  update-ca-certificates
  ```
  (Or per-command: `curl --cacert yore-local-ca.pem https://…` / `SSL_CERT_FILE=yore-local-ca.pem`.)
- **Windows:**
  ```cmd
  curl -fsSL http://10.0.2.1/.yore/ca.pem -o yore-local-ca.crt
  certutil -addstore -f Root yore-local-ca.crt
  ```
- **macOS:**
  ```sh
  curl -fsSL http://10.0.2.1/.yore/ca.pem -o yore-local-ca.pem
  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain yore-local-ca.pem
  ```
- **Firefox / Gecko:** Settings → Privacy & Security → View Certificates → Authorities → Import `yore-local-ca.pem`.

## Internet

- A Wisp uplink carries off-LAN IPv4 and IPv6. It is on by default through
  the first demo relay; turn it off here and the desktop asks before the next
  guest reaches the Internet. Demo relays may only dial IPv4; a dual-stack
  self-hosted Wisp works with both. The provider carries the traffic: it can see
  which sites your machines visit, but not what goes over https.
- **Provider** — two public demo relays, Puter (paste an API token), or
  **Custom relay**: your own gateway. Pick that and enter its WebSocket URL
  (`wss://relay.example.com/`; an `https://` address is upgraded for you) plus
  the Wisp protocol version — v1 unless your relay negotiates the v2
  INFO/PROTOEXT handshake. The URL is kept even while another provider is
  selected, so switching back doesn't lose it.

## Tailscale

Join your Tailscale tailnet directly from the browser. Tailscale runs on a
dedicated `tailscale0` virtual interface wired into Yore's TCP/IP stack:

- **Connect to Tailscale** — starts the Tailscale client and opens a sign-in
  link for `login.tailscale.com` (or paste a Tailscale auth key). Your device
  keys are saved in this profile so you stay signed in across reloads; use
  **Sign Out** to revoke and clear them.
- **MagicDNS & Routing** — once connected, tailnet IPv4 (`100.64.0.0/10`),
  IPv6 (`fd7a:115c:a1e0::/48`), MagicDNS hostnames, and non-conflicting subnet
  routes work from Terminal, Surf, emulated apps, and Linux/Machines guests
  (guest traffic is automatically NATed behind this device's Tailscale address).
- **No exit nodes** — Internet traffic continues to use the Internet tab's
  uplink rather than routing through a Tailscale exit node.

## Saving

- **OK** saves your changes and closes the window.
- **Apply** saves and keeps the window open.
- **Cancel** discards changes.

This is an advanced setting; the defaults work for most uses.
