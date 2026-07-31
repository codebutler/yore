/*
 * pcemu.c — pc's emscripten entry point for TinyEMU (RISC-V), replacing
 * upstream jsemu.c.
 *
 * Differences from jsemu.c (Bellard's JSLinux entry):
 *   - Self-contained boot: bios / kernel / rootfs are read SYNCHRONOUSLY from
 *     MEMFS (the worker preloads them via FS.writeFile) instead of being
 *     streamed over HTTP with the wget/fs_net machinery. pc vendors every
 *     asset (no CDN / no remote fetch — the project rule), so there is nothing
 *     to download at runtime.
 *   - No config file: the machine parameters are built directly in C. The only
 *     machine we compile is riscv64 (the viable in-browser TinyEMU target;
 *     TinyEMU's x86 "emulator" is a host-only KVM wrapper — see SOURCE.md).
 *   - A plain text console (virtio-console / hvc0) bridged to xterm.js on the
 *     main thread; no framebuffer. The whole module runs inside a dedicated
 *     Web Worker, so the setTimeout-driven run loop never touches the desktop
 *     main thread (the workers rule).
 *   - pause / resume / reset control hooks the pc backend drives.
 *
 * MIT-licensed, like TinyEMU itself (see ../LICENSE).
 */
#include <stdlib.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <inttypes.h>
#include <assert.h>
#include <emscripten.h>

#include "cutils.h"
#include "iomem.h"
#include "virtio.h"
#include "machine.h"
#include "list.h"

/* provided in pclib.js */
extern void console_write(void *opaque, const uint8_t *buf, int len);
extern void console_get_size(int *pw, int *ph);
/* guest → host: a frame the emulated NIC wants to transmit. Set as the
   EthernetDevice's write_packet; pclib.js forwards it to the worker. */
extern void net_recv_packet(EthernetDevice *bs, const uint8_t *buf, int len);
/* guest → host: virtio-block rootfs activity (status-bar HDD LED). */
extern void pc_disk_activity(void);
/* provided by the virtio-9p-proxy patch (virtio.c): forget the raw-9P proxy
   device so late host replies drop instead of touching a dead machine. */
extern void pc_9p_proxy_detach(void);

/* ------------------------------------------------------------------ */
/* console fifo (guest input) — same ring as upstream jsemu.c          */
/* ------------------------------------------------------------------ */

static uint8_t console_fifo[16384];
static int console_fifo_windex;
static int console_fifo_rindex;
static int console_fifo_count;
static BOOL console_resize_pending;

static int console_read(void *opaque, uint8_t *buf, int len)
{
    int out_len, l;
    len = min_int(len, console_fifo_count);
    console_fifo_count -= len;
    out_len = 0;
    while (len != 0) {
        l = min_int(len, (int)sizeof(console_fifo) - console_fifo_rindex);
        memcpy(buf + out_len, console_fifo + console_fifo_rindex, l);
        len -= l;
        out_len += l;
        console_fifo_rindex += l;
        if (console_fifo_rindex == (int)sizeof(console_fifo))
            console_fifo_rindex = 0;
    }
    return out_len;
}

/* called from JS — queue a buffer of keyboard bytes for the guest tty */
EMSCRIPTEN_KEEPALIVE
void pc_console_queue(const uint8_t *buf, int len)
{
    int i;
    for (i = 0; i < len; i++) {
        if (console_fifo_count >= (int)sizeof(console_fifo))
            break; /* drop on overflow */
        console_fifo[console_fifo_windex] = buf[i];
        if (++console_fifo_windex == (int)sizeof(console_fifo))
            console_fifo_windex = 0;
        console_fifo_count++;
    }
}

/* called from JS after it updates Module.pcCols/pcRows — flag a tty resize
   (the actual cols/rows are read back through pclib.js's console_get_size). */
EMSCRIPTEN_KEEPALIVE
void pc_console_resize(void)
{
    console_resize_pending = TRUE;
}

static CharacterDevice *console_init(void)
{
    CharacterDevice *dev;
    console_resize_pending = TRUE;
    dev = mallocz(sizeof(*dev));
    dev->write_data = console_write;
    dev->read_data = console_read;
    return dev;
}

/* ------------------------------------------------------------------ */
/* local block device (MEMFS-backed) — from upstream temu.c            */
/* ------------------------------------------------------------------ */

#define SECTOR_SIZE 512

typedef struct BlockDeviceFile {
    FILE *f;
    int64_t nb_sectors;
    uint8_t **sector_table; /* snapshot (copy-on-write) mode */
} BlockDeviceFile;

/* Drive 0 COW table — exported for persistent-disk flush (saveDisk). */
static BlockDeviceFile *g_drive0_bf;

static int64_t bf_get_sector_count(BlockDevice *bs)
{
    BlockDeviceFile *bf = bs->opaque;
    return bf->nb_sectors;
}

static int bf_read_async(BlockDevice *bs, uint64_t sector_num, uint8_t *buf,
                         int n, BlockDeviceCompletionFunc *cb, void *opaque)
{
    BlockDeviceFile *bf = bs->opaque;
    int i;
    if (!bf->f)
        return -1;
    pc_disk_activity();
    for (i = 0; i < n; i++) {
        if (bf->sector_table[sector_num]) {
            memcpy(buf, bf->sector_table[sector_num], SECTOR_SIZE);
        } else {
            fseek(bf->f, sector_num * SECTOR_SIZE, SEEK_SET);
            if (fread(buf, 1, SECTOR_SIZE, bf->f) != SECTOR_SIZE) {
                /* reads past EOF (fresh ext2 slack) → zero fill */
                memset(buf, 0, SECTOR_SIZE);
            }
        }
        sector_num++;
        buf += SECTOR_SIZE;
    }
    return 0; /* synchronous */
}

static int bf_write_async(BlockDevice *bs, uint64_t sector_num,
                          const uint8_t *buf, int n,
                          BlockDeviceCompletionFunc *cb, void *opaque)
{
    BlockDeviceFile *bf = bs->opaque;
    int i;
    /* copy-on-write snapshot: writes stay in RAM, the MEMFS image is pristine,
       so a reset re-reads a clean disk. */
    if ((int64_t)(sector_num + n) > bf->nb_sectors)
        return -1;
    pc_disk_activity();
    for (i = 0; i < n; i++) {
        if (!bf->sector_table[sector_num])
            bf->sector_table[sector_num] = malloc(SECTOR_SIZE);
        memcpy(bf->sector_table[sector_num], buf, SECTOR_SIZE);
        sector_num++;
        buf += SECTOR_SIZE;
    }
    return 0;
}

static BlockDevice *block_device_init_mem(const char *filename)
{
    BlockDevice *bs;
    BlockDeviceFile *bf;
    int64_t file_size;
    FILE *f;

    f = fopen(filename, "rb");
    if (!f) {
        vm_error("tinyemu: cannot open drive %s\n", filename);
        return NULL;
    }
    fseek(f, 0, SEEK_END);
    file_size = ftello(f);

    bs = mallocz(sizeof(*bs));
    bf = mallocz(sizeof(*bf));
    bf->nb_sectors = file_size / SECTOR_SIZE;
    bf->f = f;
    bf->sector_table = mallocz(sizeof(bf->sector_table[0]) * bf->nb_sectors);

    bs->opaque = bf;
    bs->get_sector_count = bf_get_sector_count;
    bs->read_async = bf_read_async;
    bs->write_async = bf_write_async;
    g_drive0_bf = bf;
    return bs;
}

/* Number of dirty (written) 512-byte sectors on drive 0. */
EMSCRIPTEN_KEEPALIVE
int pc_disk_dirty_count(void)
{
    int64_t i, n = 0;
    if (!g_drive0_bf)
        return -1;
    for (i = 0; i < g_drive0_bf->nb_sectors; i++) {
        if (g_drive0_bf->sector_table[i])
            n++;
    }
    return (int)n;
}

/* Export dirty sectors: indices[max] + data[max * 512]. Returns count written,
   or -1 on error. Used by the worker to pack a CBHD persistent-disk overlay. */
EMSCRIPTEN_KEEPALIVE
int pc_disk_export_dirties(uint32_t *indices, uint8_t *data, int max)
{
    int64_t i;
    int n = 0;
    if (!g_drive0_bf || !indices || !data || max < 0)
        return -1;
    for (i = 0; i < g_drive0_bf->nb_sectors && n < max; i++) {
        if (!g_drive0_bf->sector_table[i])
            continue;
        indices[n] = (uint32_t)i;
        memcpy(data + (size_t)n * SECTOR_SIZE, g_drive0_bf->sector_table[i],
               SECTOR_SIZE);
        n++;
    }
    return n;
}

/* Seed one COW cell from a durable overlay (call after pc_vm_start so
   g_drive0_bf exists). Prior dirties then stay in sector_table and re-export
   on the next saveDisk — baking into root.bin would lose them. */
EMSCRIPTEN_KEEPALIVE
int pc_disk_apply_dirty(uint32_t index, const uint8_t *data, int len)
{
    if (!g_drive0_bf || !data || len != SECTOR_SIZE)
        return -1;
    if ((int64_t)index >= g_drive0_bf->nb_sectors)
        return -1;
    if (!g_drive0_bf->sector_table[index])
        g_drive0_bf->sector_table[index] = malloc(SECTOR_SIZE);
    memcpy(g_drive0_bf->sector_table[index], data, SECTOR_SIZE);
    return 0;
}

static int load_file_mem(uint8_t **pbuf, const char *filename)
{
    FILE *f;
    long size;
    uint8_t *buf;

    f = fopen(filename, "rb");
    if (!f) {
        vm_error("tinyemu: cannot open %s\n", filename);
        return -1;
    }
    fseek(f, 0, SEEK_END);
    size = ftell(f);
    fseek(f, 0, SEEK_SET);
    buf = malloc(size);
    if (fread(buf, 1, size, f) != (size_t)size) {
        vm_error("tinyemu: read error on %s\n", filename);
        free(buf);
        fclose(f);
        return -1;
    }
    fclose(f);
    *pbuf = buf;
    return size;
}

/* ------------------------------------------------------------------ */
/* machine lifecycle                                                   */
/* ------------------------------------------------------------------ */

static VirtMachine *global_vm;
static BOOL vm_paused;

/* MEMFS paths the worker preloads before calling pc_vm_start. */
#define PACK_BIOS   "/pack/bios.bin"
#define PACK_KERNEL "/pack/kernel.bin"
#define PACK_DRIVE  "/pack/root.bin"

static VirtMachine *build_machine(int ram_mb, const char *cmdline,
                                  int net_enabled, int fs_enabled)
{
    VirtMachineParams *p;
    VirtMachine *m;
    int len, i;

    p = mallocz(sizeof(VirtMachineParams));
    virt_machine_set_defaults(p);
    p->vmc = &riscv_machine_class;
    p->machine_name = strdup("riscv64");
    p->vmc->virt_machine_set_defaults(p);

    p->ram_size = (uint64_t)ram_mb << 20;
    p->rtc_real_time = TRUE;

    len = load_file_mem(&p->files[VM_FILE_BIOS].buf, PACK_BIOS);
    if (len < 0)
        return NULL;
    p->files[VM_FILE_BIOS].len = len;

    len = load_file_mem(&p->files[VM_FILE_KERNEL].buf, PACK_KERNEL);
    if (len < 0)
        return NULL;
    p->files[VM_FILE_KERNEL].len = len;

    if (cmdline && cmdline[0])
        p->cmdline = strdup(cmdline);

    p->tab_drive[0].block_dev = block_device_init_mem(PACK_DRIVE);
    if (!p->tab_drive[0].block_dev)
        return NULL;
    p->drive_count = 1;

    /* virtio-net: the guest→host TX handler is net_recv_packet (pclib.js);
       the host→guest RX path (device_write_packet) is filled in by the
       virtio-net device during virt_machine_init. Frames are bridged to pc's
       js/vnet LAN by the backend. (Same wiring as upstream jsemu.c.) */
    if (net_enabled) {
        EthernetDevice *net = mallocz(sizeof(EthernetDevice));
        net->mac_addr[0] = 0x02;
        for (i = 1; i < 6; i++)
            net->mac_addr[i] = (int)(emscripten_random() * 256);
        net->write_packet = net_recv_packet;
        net->opaque = NULL;
        p->tab_eth[0].net = net;
        p->eth_count = 1;
    }

    /* Native virtio-9p → pc VFS (#658): a raw-passthrough 9P device (mount
       tag "yorevfs"). fs_dev = NULL selects the proxy mode added by the
       virtio-9p-proxy patch — T-messages ship to the host, which answers
       from pc's shared 9P/VFS server; no FSDevice, no guest networking
       needed. The guest mounts it with trans=virtio (see guest-init.sh). */
    if (fs_enabled) {
        p->tab_fs[0].tag = strdup("yorevfs");
        p->tab_fs[0].fs_dev = NULL;
        p->fs_count = 1;
    }

    p->console = console_init();

    m = virt_machine_init(p);

    if (m && m->net)
        m->net->device_set_carrier(m->net, TRUE);

    virt_machine_free_config(p);
    free(p);
    return m;
}

/* need to be long enough to hide the non-zero delay of setTimeout(_, 0) */
#define MAX_EXEC_TOTAL_CYCLE 3000000
#define MAX_EXEC_CYCLE        200000
#define MAX_SLEEP_TIME 10 /* in ms */

void virt_machine_run(void *opaque);

static void schedule_run(VirtMachine *m, int delay)
{
    emscripten_async_call(virt_machine_run, m, delay);
}

void virt_machine_run(void *opaque)
{
    VirtMachine *m = opaque;
    int delay, i;

    if (m != global_vm)
        return; /* stale timer from a torn-down / reset machine */

    if (vm_paused) {
        schedule_run(m, MAX_SLEEP_TIME);
        return;
    }

    if (m->console_dev && virtio_console_can_write_data(m->console_dev)) {
        uint8_t buf[128];
        int ret, len;
        len = virtio_console_get_write_len(m->console_dev);
        len = min_int(len, (int)sizeof(buf));
        ret = m->console->read_data(m->console->opaque, buf, len);
        if (ret > 0)
            virtio_console_write_data(m->console_dev, buf, ret);
        if (console_resize_pending) {
            int w, h;
            console_get_size(&w, &h);
            virtio_console_resize_event(m->console_dev, w, h);
            console_resize_pending = FALSE;
        }
    }

    i = 0;
    for (;;) {
        delay = virt_machine_get_sleep_duration(m, MAX_SLEEP_TIME);
        if (delay != 0 || i >= MAX_EXEC_TOTAL_CYCLE / MAX_EXEC_CYCLE)
            break;
        virt_machine_interp(m, MAX_EXEC_CYCLE);
        i++;
    }

    schedule_run(m, delay == 0 ? 0 : MAX_SLEEP_TIME);
}

/* called from JS — boot a fresh riscv64 machine */
EMSCRIPTEN_KEEPALIVE
int pc_vm_start(int ram_mb, const char *cmdline, int net_enabled, int fs_enabled)
{
    VirtMachine *m = build_machine(ram_mb, cmdline, net_enabled, fs_enabled);
    if (!m)
        return -1;
    global_vm = m;
    vm_paused = FALSE;
    schedule_run(m, 0);
    return 0;
}

EMSCRIPTEN_KEEPALIVE
void pc_vm_pause(void) { vm_paused = TRUE; }

EMSCRIPTEN_KEEPALIVE
void pc_vm_resume(void) { vm_paused = FALSE; }

/* reset = tear the machine down and rebuild it from the pristine MEMFS
   image (the block device is copy-on-write, so this is a clean boot). */
EMSCRIPTEN_KEEPALIVE
int pc_vm_reset(int ram_mb, const char *cmdline, int net_enabled, int fs_enabled)
{
    VirtMachine *old = global_vm;
    VirtMachine *m;
    global_vm = NULL; /* stop the run loop of the old instance */
    pc_9p_proxy_detach(); /* drop in-flight host 9P replies for the old machine */
    if (old)
        virt_machine_end(old);
    m = build_machine(ram_mb, cmdline, net_enabled, fs_enabled);
    if (!m)
        return -1;
    global_vm = m;
    vm_paused = FALSE;
    schedule_run(m, 0);
    return 0;
}

/* called from JS — inject an inbound frame (host → guest NIC). */
EMSCRIPTEN_KEEPALIVE
void pc_net_rx(const uint8_t *buf, int len)
{
    if (global_vm && global_vm->net)
        global_vm->net->device_write_packet(global_vm->net, buf, len);
}
