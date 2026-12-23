# Yore Local CA & TLS 1.3 Termination (`*.yore.internal`)

The yore6 proxy terminates **TLS 1.3 (RFC 8446)** in pure WebCrypto on TCP port
**443** for `*.yore.internal` destinations, handing the decrypted HTTP/1.1 byte
stream cleanly to the existing Surf HTTP proxy (`sdk/system/web/proxy.ts`). Port
**80** HTTP continues to operate unchanged.

## Components (`sdk/system/vnet/internal/proxy/`)

- `tls-x509.ts` — ASN.1 DER / PEM encoder and X.509 v3 certificate builder
  (ECDSA P-256 + SHA-256, `ecdsa-with-SHA256`). Enforces strict RFC 1123 DNS
  hostname validation via `isAllowedTlsHostname()` so certificates are **only**
  minted under `*.yore.internal` (never for public domains, IP literals, or
  wildcards).
- `local-ca.ts` — Generates and persists one per-profile Root CA
  (`CN=Yore Local CA`, `O=Yore`, `BasicConstraints CA:TRUE, pathLen:0`,
  `KeyUsage keyCertSign, cRLSign`) in `localStorage` (`yore.vnet.localCa.v1`)
  via `sdk/platform/storage.ts`, and maintains a bounded LRU cache (256 entries)
  of on-demand leaf certificates (`KeyUsage digitalSignature`,
  `EKU serverAuth`, `SAN dNSName`).
- `tls13.ts` — RFC 8446 TLS 1.3 server over WebCrypto (`TLS_AES_128_GCM_SHA256`,
  ECDHE `X25519` and `P-256` with `HelloRetryRequest` fallback, SNI validation,
  ALPN `http/1.1`, middlebox CCS handling, post-handshake `KeyUpdate`, and clean
  `close_notify` shutdown).
- `dispatch.ts` — Terminates TLS 1.3 for `protocol: "https"` bindings before
  invoking the manifest plugin's `handleConnection()`. No imports from
  `sdk/system/web/` or `apps/*`.

## Guest CA Distribution & Trust-Store Provisioning

Because external guest OS images are not rebuilt for every profile, the
per-profile Root CA certificate (public cert only; private key never leaves the
host) is exposed through three guest-reachable channels:

1. **Gateway HTTP endpoint (port 80):**
   `GET http://10.0.2.1/.yore/ca.pem` (also `http://yore.internal/.yore/ca.pem`
   and `http://[fdcb:0:0:2::1]/.yore/ca.pem`, linked from the Surf directory).
   Only this computer and its guests are given it.
2. **`/Ctl` control bridge (TCP `:1024` and QEMU vsock):**
   `CAGET 0\n` → `OK <len>\n<PEM>`.
3. **YoreFS 9P export (TCP `:564` and virtio-9p):**
   Published best-effort to `${appDataFolder("vnet")}/yore-local-ca.pem` when
   the 9P server initializes (guest mount path
   `<mount>/Home/Library/vnet/yore-local-ca.pem`).

### Installing the Root CA in Guests

- **Linux (Debian / Ubuntu / Alpine):**
  ```sh
  curl -fsSL http://10.0.2.1/.yore/ca.pem \
    -o /usr/local/share/ca-certificates/yore-local-ca.crt
  update-ca-certificates
  ```
- **Linux (NixOS / Fedora / RHEL):**
  - Per-process / ephemeral: `export SSL_CERT_FILE=/path/to/yore-local-ca.pem`
  - Fedora/RHEL system store: copy to `/etc/pki/ca-trust/source/anchors/yore-local-ca.pem` and run `update-ca-trust`.
- **Windows:**
  ```cmd
  curl -fsSL http://10.0.2.1/.yore/ca.pem -o yore-local-ca.crt
  certutil -addstore -f Root yore-local-ca.crt
  ```
- **macOS:**
  ```sh
  curl -fsSL http://10.0.2.1/.yore/ca.pem -o yore-local-ca.pem
  sudo security add-trusted-cert -d -r trustRoot \
    -k /Library/Keychains/System.keychain yore-local-ca.pem
  ```
- **Firefox / Gecko:** Import `yore-local-ca.pem` under **Authorities** in
  Certificate Manager (or via `policies.json` `Certificates.Install`).
