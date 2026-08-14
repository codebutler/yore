# wineyore.drv build products

Prebuilt `wineyore.drv` (PE) + `wineyore.so` (unixlib) for Wine 11.0, rebuilt
from `dlls/wineyore.drv/` when the guest driver changes.

Includes `YORE_ProcessEvents` / `yore_drain_host_events` (host→guest
INPUT/CHROME via `NtUserSendHardwareInput`), drained by a **dedicated thread**
started from `DllMain` (the winewayland `read_events` pattern).

That thread is what makes input work at all: do **not** `set_queue_fd(/dev/yorewm)`
on BoxedWine ST (SAB poll deadlocks wineserver before any HWND appears), and
without a queue fd the server never sets `QS_DRIVER`, so win32u never calls
`pProcessEvents`. Draining only from surface flush — the previous shipping
state — meant input moved only while the guest happened to be painting, so an
app resting on a static dialog ignored every click.

The shipping root FS (`boxedwine-fs` on R2) embeds these. Republish by
dispatching **Rebuild BoxedWine FS disc** with `inject_wineyore=true` (downloads
the current channel zip, replaces the three wineyore paths, uploads a new
version) — or rebuild the whole FS with `build-fs.sh`. Pushing these two
binaries to `main` also triggers that workflow automatically.
