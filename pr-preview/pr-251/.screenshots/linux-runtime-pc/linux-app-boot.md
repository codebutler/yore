# Linux app boots to a shell — before/after vendoring

**Shows:** The Linux app launched in the desktop, booting the linux-wasm kernel to a BusyBox shell in a TERMINAL window. **Before** = the old pc-owned engine (`js/linux/boot.js` + `ninep/` + `nix-*.js`); **After** = the same app booting through the vendored engine (`vendor/linux-wasm/runtime/`, synced from nix-wasm) via the thin `kernel-service.js`. The two are **byte-for-byte identical** — the runtime extraction is transparent at the UI level (same artifacts, same boot path, same terminal).
**Area:** `js/linux/`, `js/apps/linux/`, `vendor/linux-wasm/runtime/`
**Used in:** Phase B PR · branch `linux-runtime-pc`
**Captured:** 2026-06-18 (headless Chromium, `?user=tester&mocknet=1`, full nix-system boot)

<table>
  <tr><th>Before (pc-owned engine)</th><th>After (vendored engine)</th></tr>
  <tr>
    <td><img src="./linux-app-boot-before.png" alt="Linux app booting to a shell — before"></td>
    <td><img src="./linux-app-boot-after.png" alt="Linux app booting to a shell — after"></td>
  </tr>
</table>
