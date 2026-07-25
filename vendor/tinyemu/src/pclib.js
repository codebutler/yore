/*
 * pclib.js — emscripten --js-library for pc's TinyEMU build (replaces
 * upstream js/lib.js). Only the two console hooks the RISC-V text-console
 * machine needs; the framebuffer / network / file-buffer glue in upstream
 * lib.js is dropped (pc's TinyEMU backend is a text console with a vendored
 * block-device rootfs — no simplefb, no in-engine net, no HTTP asset loading).
 *
 * The whole module runs inside pc's TinyEMU Worker, so these callbacks fire on
 * the worker thread. `Module.pcOnConsole` / `Module.pcCols` / `Module.pcRows`
 * are wired by tinyemu-worker.ts.
 *
 * MIT-licensed, like TinyEMU itself (see ../LICENSE).
 */
mergeInto(LibraryManager.library, {
    /* guest → host: virtio-console output bytes */
    console_write: function (opaque, buf, len) {
        if (Module.pcOnConsole) {
            /* copy out of the wasm heap — the caller reuses the buffer */
            Module.pcOnConsole(HEAPU8.slice(buf, buf + len));
        }
    },

    /* host → guest: current terminal size (for the tty winsize) */
    console_get_size: function (pw, ph) {
        HEAPU32[pw >> 2] = Module.pcCols || 80;
        HEAPU32[ph >> 2] = Module.pcRows || 25;
    },

    /* guest → host: a frame the emulated NIC transmitted. Copy it out of the
       wasm heap and hand it to the worker (which bridges to pc's vnet LAN). */
    net_recv_packet: function (bs, buf, len) {
        if (Module.pcOnNetTx) {
            Module.pcOnNetTx(HEAPU8.slice(buf, buf + len));
        }
    },

    /* guest → host: a raw 9P T-message from the virtio-9p proxy device
       (virtio-9p-proxy.patch, #658). Copy it out of the wasm heap; the worker
       routes it to pc's shared 9P/VFS server on the main thread and answers
       through the _pc_9p_reply export. */
    fs9_pc_request: function (queue_idx, desc_idx, buf, len) {
        if (Module.pcOn9pRequest) {
            Module.pcOn9pRequest(queue_idx, desc_idx, HEAPU8.slice(buf, buf + len));
        }
    },

    /* guest → host: virtio-block rootfs activity (Machines status-bar LED). */
    pc_disk_activity: function () {
        if (Module.pcOnDiskActivity) {
            Module.pcOnDiskActivity();
        }
    },
});
