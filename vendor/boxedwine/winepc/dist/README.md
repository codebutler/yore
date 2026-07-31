# winepc.drv build products

Prebuilt `winepc.drv` (PE) + `winepc.so` (unixlib) for Wine 11.0, rebuilt
from `dlls/winepc.drv/` when the guest driver changes.

Includes `WINEPC_ProcessEvents` (host→guest INPUT/CHROME drain via
`NtUserSendHardwareInput`) and `/dev/pcwm` `set_queue_fd` registration so
QS_DRIVER wakes the message loop.

The shipping root FS (`boxedwine-fs` on R2) embeds these. Republish by
dispatching **Rebuild BoxedWine FS disc** with `inject_winepc=true` (downloads
the current channel zip, replaces the three winepc paths, uploads a new
version) — or rebuild the whole FS with `build-fs.sh`. Pushing these two
binaries to `main` also triggers that workflow automatically.
