# Nix builds a package in the pc Terminal app

**Shows:** A `nix build` of a trivial derivation running in the real pc desktop Terminal app (Linux-kernel shell) — `building '/nix/store/…-hi.drv'...` → `/nix/store/98msb…-hi`. No setup typed: pc-init wires `nix` into PATH, writes `nix.conf`, and creates `/nix`.
**Area:** js/linux/ (guest-tools export, kernel-service wiring) · vendor/linux-wasm/pc-init
**Used in:** PR #234 · #139 Phase B
**Captured:** 2026-06-14

![Nix building a derivation in the pc Terminal app](./nix-terminal-app.png)
