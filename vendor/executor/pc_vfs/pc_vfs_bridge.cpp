// pc_vfs_bridge — Executor's /mac volume over the pc sync-VFS servicer
// (#660 Strategy B, docs/vfs-sync-api-plan.md § Executor).
//
// Executor is PROXY_TO_PTHREAD: main() and the emulator run on pool pthreads,
// and emscripten proxies every FS syscall to the browser-main thread, so a
// custom FS.mount backend's node_ops would run on main where Atomics.wait is
// illegal — Strategy A (VFSFS in a worker) can't work here. Instead we OVERRIDE
// the libc file functions with strong symbols and, for paths under /mac, service
// them over a futex ring in the SHARED wasm heap: the calling pthread blocks in
// memory.atomic.wait32 while the browser-main servicer (js/apps/executor/
// mac-volume-servicer.ts, backing mac-volume-backing.ts) runs the request
// against the real desktop VFS and wakes it. Everything NOT under /mac (the
// ~/.executor IDBFS System Folder, cmrc, /tmp) is forwarded to the normal
// emscripten primitives — path ops to the `__syscall_*` imports, fd/dir ops to
// wasi `__wasi_fd_*` / `__syscall_getdents64` — which proxy to main untouched.
//
// Why strong overrides and NOT `-Wl,--wrap=...`: under PROXY_TO_PTHREAD, wasm-ld
// `--wrap` does NOT intercept the pthread's libc file calls (emscripten routes
// them below the wrapped symbol — verified: a `--wrap=stat` fires single-threaded
// but not under -sPROXY_TO_PTHREAD). A strong symbol definition DOES override
// musl's, on the pthread, so it is the mechanism that works here.
//
// LocalVolume is left entirely unmodified: it walks /mac with boost::filesystem
// (opendir/readdir/stat) and reads forks with POSIX open/read/write/lseek, and
// both bottom out in the libc symbols defined here.
//
// The ring layout MUST stay in sync with js/kernel/wasi/futex.ts (header slot
// indices, TURN_*, OP.*); the wire `status` is a musl errno directly
// (js/kernel/wasi/sync-vfs.ts ERRNO uses the POSIX numbers).

#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <cstdio>
#include <cstdarg>
#include <cerrno>
#include <sys/stat.h>
#include <fcntl.h>
#include <dirent.h>
#include <unistd.h>
#include <sys/uio.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <emscripten/syscalls.h>
#include <wasi/api.h>

#define AT_FDCWD_ (-100)

// ── ring layout — MUST stay in sync with js/kernel/wasi/futex.ts ─────────────
enum {
  I_TURN = 0,
  I_OP = 1,
  I_STATUS = 2,
  I_REQ_LEN = 3,
  I_RES_LEN = 4,
  I_ARG_OFF = 5,
  I_ARG_LEN = 6,
  I_WROTE = 7,
  I_SIGNAL = 8,
  HEADER_SLOTS = 9,
};
static const int DATA_OFFSET = HEADER_SLOTS * 4;
// Servicer default is 256 KiB (mac-volume-servicer.ts). The C ring must match
// the byteLength the host maps: DATA_OFFSET + PC_VFS_DATA_BYTES.
static const int PC_VFS_DATA_BYTES = 256 * 1024;
static const int RING_BYTES = DATA_OFFSET + PC_VFS_DATA_BYTES;

enum { TURN_WORKER = 0, TURN_SERVICER = 1 };

// OP.* — MUST stay in sync with js/kernel/wasi/futex.ts
enum {
  OP_STAT = 1,
  OP_LIST = 2,
  OP_READ = 3,
  OP_WRITE = 4,
  OP_TRUNCATE = 5,
  OP_MKDIR = 6,
  OP_REMOVE = 7,
  OP_MOVE = 20,
};

// The shared ring, in the wasm data segment (shared memory under -pthread). The
// host maps it read/write at _pc_vfs_ring(). 16-aligned so the Int32Array view
// the host builds is 4-aligned. Not `volatile` — the __atomic_* builtins +
// memory.atomic.wait/notify carry the ordering.
alignas(16) static int32_t g_ring[RING_BYTES / 4];

extern "C" EMSCRIPTEN_KEEPALIVE uintptr_t pc_vfs_ring(void) {
  return reinterpret_cast<uintptr_t>(g_ring);
}

static inline int32_t* ctrl() { return g_ring; }
static inline unsigned char* data() {
  return reinterpret_cast<unsigned char*>(g_ring) + DATA_OFFSET;
}

// ── debug logging (instrument-first, per CLAUDE.md) ──────────────────────────
// PC_VFS_DEBUG=1 → every /mac call the shim routes narrates to stderr with a
// [pc-vfs] prefix (localStorage["cb.executor.vfsDebug"]="1", wired in
// executor-window.ts). Off by default.
static int dbg_on() {
  static int v = -1;
  if (v < 0) {
    const char* e = getenv("PC_VFS_DEBUG");
    v = (e && e[0] == '1') ? 1 : 0;
  }
  return v;
}
#define DBG(...) do { if (dbg_on()) { fprintf(stderr, "[pc-vfs] " __VA_ARGS__); fputc('\n', stderr); fflush(stderr); } } while (0)

// ── one synchronous request/response round-trip to the main-thread servicer ──
static int pc_vfs_call(int op, const char* path, int32_t offset, int32_t arglen,
                       const void* data_in, int data_in_len,
                       void* out, int out_cap, int32_t* out_wrote) {
  // The servicer lives on the browser-main thread; a /mac call issued FROM main
  // (proxied FS work, the rootless compositor, module init) can't block for it
  // — it would deadlock. Fail fast instead of hanging.
  if (emscripten_is_main_runtime_thread()) {
    static int warned = 0;
    if (!warned) { warned = 1; fprintf(stderr, "[pc-vfs] WARN /mac op=%d on MAIN thread — failing (path=%s)\n", op, path ? path : ""); fflush(stderr); }
    errno = EAGAIN;
    return -1;
  }
  int path_len = path ? (int)strlen(path) : 0;
  if (path_len + data_in_len > PC_VFS_DATA_BYTES) {
    errno = EMSGSIZE;
    return -1;
  }
  unsigned char* d = data();
  if (path_len) memcpy(d, path, path_len);
  if (data_in && data_in_len) memcpy(d + path_len, data_in, data_in_len);

  int32_t* c = ctrl();
  c[I_OP] = op;
  c[I_REQ_LEN] = path_len;
  c[I_ARG_OFF] = offset;
  c[I_ARG_LEN] = arglen;

  // Hand off to the servicer and block until it flips the turn back. The store
  // is release, the notify wakes the main-thread waitAsync, the wait parks this
  // pthread, and the reload-after-wake is acquire (pairs with the servicer's
  // release store of TURN_WORKER — makes the response bytes visible).
  __atomic_store_n(&c[I_TURN], TURN_SERVICER, __ATOMIC_SEQ_CST);
  __builtin_wasm_memory_atomic_notify((int*)&c[I_TURN], 1);
  while (__atomic_load_n(&c[I_TURN], __ATOMIC_SEQ_CST) == TURN_SERVICER)
    __builtin_wasm_memory_atomic_wait32((int*)&c[I_TURN], TURN_SERVICER, -1);

  int status = c[I_STATUS];
  if (status != 0) {
    errno = status; // wire status is a musl errno (sync-vfs.ts ERRNO)
    return -1;
  }
  int res_len = c[I_RES_LEN];
  if (out && res_len > 0) {
    int n = res_len < out_cap ? res_len : out_cap;
    memcpy(out, d, n);
  }
  if (out_wrote) *out_wrote = c[I_WROTE];
  return res_len;
}

// ── path routing (dynamic mount table) ───────────────────────────────────────
// The host registers guest mount prefixes it serves live from the VFS via
// _pc_vfs_mount() — "/mac" (the writable Mac disk) at boot, plus a read-only
// mount per launched-in-place external app (#660). A path under ANY registered
// prefix routes to the servicer, which carries the FULL guest path and dispatches
// it to the right per-mount backing (js/apps/executor/mac-volume-servicer.ts's
// router). Everything else forwards to the real emscripten FS.
static const int MAX_MOUNTS = 16;
static char g_mounts[MAX_MOUNTS][256];
static int g_mount_count = 0;

extern "C" EMSCRIPTEN_KEEPALIVE void pc_vfs_mount(const char* prefix) {
  if (!prefix || g_mount_count >= MAX_MOUNTS) return;
  for (int i = 0; i < g_mount_count; i++)
    if (strcmp(g_mounts[i], prefix) == 0) return; // already mounted
  strncpy(g_mounts[g_mount_count], prefix, sizeof(g_mounts[0]) - 1);
  g_mounts[g_mount_count][sizeof(g_mounts[0]) - 1] = '\0';
  __atomic_store_n(&g_mount_count, g_mount_count + 1, __ATOMIC_SEQ_CST);
}
extern "C" EMSCRIPTEN_KEEPALIVE void pc_vfs_unmount(const char* prefix) {
  for (int i = 0; i < g_mount_count; i++)
    if (strcmp(g_mounts[i], prefix) == 0) {
      for (int j = i; j + 1 < g_mount_count; j++) strcpy(g_mounts[j], g_mounts[j + 1]);
      __atomic_store_n(&g_mount_count, g_mount_count - 1, __ATOMIC_SEQ_CST);
      return;
    }
}

// Under any registered mount prefix? "/mac" or "/mac/..." but not "/macfoo".
static bool is_mounted(const char* p) {
  if (!p || p[0] != '/') return false;
  int n = __atomic_load_n(&g_mount_count, __ATOMIC_SEQ_CST);
  for (int i = 0; i < n; i++) {
    size_t len = strlen(g_mounts[i]);
    if (strncmp(p, g_mounts[i], len) == 0 && (p[len] == '\0' || p[len] == '/')) return true;
  }
  return false;
}

// ── synthetic fd + DIR tables ────────────────────────────────────────────────
// pc_vfs fds/DIRs are OURS; real fds/DIRs come from the forwarded primitives.
static const int PCVFS_FD_BASE = 0x40000000;

struct PcFd {
  bool used;
  char path[1024]; // relative guest path
  int64_t offset;
  bool writable;
  bool is_dir; // opened with O_DIRECTORY — boost then fdopendir()s it
};
static const int MAX_FD = 256;
static PcFd g_fds[MAX_FD];

static int alloc_fd(const char* rel, bool writable, bool is_dir) {
  for (int i = 0; i < MAX_FD; i++) {
    if (!g_fds[i].used) {
      g_fds[i].used = true;
      g_fds[i].offset = 0;
      g_fds[i].writable = writable;
      g_fds[i].is_dir = is_dir;
      strncpy(g_fds[i].path, rel, sizeof(g_fds[i].path) - 1);
      g_fds[i].path[sizeof(g_fds[i].path) - 1] = '\0';
      return PCVFS_FD_BASE + i;
    }
  }
  errno = EMFILE;
  return -1;
}
static bool is_pc_fd(int fd) { return fd >= PCVFS_FD_BASE && fd < PCVFS_FD_BASE + MAX_FD; }
static PcFd* get_fd(int fd) {
  if (!is_pc_fd(fd)) return nullptr;
  PcFd* f = &g_fds[fd - PCVFS_FD_BASE];
  return f->used ? f : nullptr;
}

// A /mac directory listing. REAL directories never become a PcDir — opendir
// forwards them to __real_opendir so they stay genuine musl DIRs (dirfd() +
// *at() status work unchanged); only the /mac case is ours.
struct PcDirEnt {
  char name[256];
  bool is_dir;
};
struct PcDir {
  bool used;
  PcDirEnt* ents;
  int count;
  int pos;
  struct dirent out;
};
static const int MAX_DIR = 64;
static PcDir g_dirs[MAX_DIR];

static PcDir* alloc_dir() {
  for (int i = 0; i < MAX_DIR; i++)
    if (!g_dirs[i].used) {
      memset(&g_dirs[i], 0, sizeof(PcDir));
      g_dirs[i].used = true;
      return &g_dirs[i];
    }
  return nullptr;
}
static bool is_pc_dir(DIR* d) {
  return d && (PcDir*)d >= &g_dirs[0] && (PcDir*)d < &g_dirs[MAX_DIR];
}

// ── stat helpers ─────────────────────────────────────────────────────────────
// The servicer's OP_STAT returns JSON: `null`, `{"type":"dir","size":0}`, or
// `{"type":"file","size":N}`. Scan it (fixed producer, mac-volume-backing.ts).
static int mac_stat(const char* rel, bool* is_dir, int64_t* size) {
  char buf[128];
  int n = pc_vfs_call(OP_STAT, rel, 0, 0, nullptr, 0, buf, sizeof(buf) - 1, nullptr);
  if (n < 0) return -1;
  buf[n < (int)sizeof(buf) ? n : (int)sizeof(buf) - 1] = '\0';
  if (n == 0 || strncmp(buf, "null", 4) == 0) {
    errno = ENOENT;
    return -1;
  }
  *is_dir = strstr(buf, "\"dir\"") != nullptr;
  const char* sz = strstr(buf, "\"size\":");
  *size = sz ? strtoll(sz + 7, nullptr, 10) : 0;
  DBG("mac_stat rel='%s' -> is_dir=%d size=%lld", rel, (int)*is_dir, (long long)*size);
  return 0;
}

static void fill_stat(struct stat* st, bool is_dir, int64_t size) {
  memset(st, 0, sizeof(*st));
  st->st_mode = (is_dir ? S_IFDIR : S_IFREG) | (is_dir ? 0755 : 0644);
  st->st_size = size;
  st->st_nlink = 1;
  st->st_blksize = 4096;
  st->st_blocks = (size + 511) / 512;
  st->st_ino = 1; // LocalVolume's CNID mapper owns identity; only needs nonzero
}

// ── forwarding helpers for real fds/dirs (non-/mac) ──────────────────────────
// emscripten's __syscall_* return kernel-convention NEGATIVE errno on failure
// (e.g. -ENOENT), not the libc -1+errno. musl's own wrappers do this conversion;
// since we REPLACE those wrappers, we must do it too — otherwise a failing real
// path (e.g. fs::exists of a not-yet-created dir) returns -2 with errno unset,
// and boost::filesystem throws filesystem_error (crashed first-boot extraction).
static inline int sysret(int r) {
  if (r < 0) { errno = -r; return -1; }
  return r;
}

static ssize_t real_read(int fd, void* buf, size_t n) {
  __wasi_iovec_t iov = {(uint8_t*)buf, n};
  size_t got = 0;
  __wasi_errno_t e = __wasi_fd_read(fd, &iov, 1, &got);
  if (e) { errno = e; return -1; }
  return (ssize_t)got;
}
static ssize_t real_write(int fd, const void* buf, size_t n) {
  __wasi_ciovec_t iov = {(const uint8_t*)buf, n};
  size_t put = 0;
  __wasi_errno_t e = __wasi_fd_write(fd, &iov, 1, &put);
  if (e) { errno = e; return -1; }
  return (ssize_t)put;
}
static off_t real_lseek(int fd, off_t off, int whence) {
  __wasi_filesize_t nr = 0;
  __wasi_errno_t e = __wasi_fd_seek(fd, off, (uint8_t)whence, &nr);
  if (e) { errno = e; return -1; }
  return (off_t)nr;
}
static int real_close(int fd) {
  __wasi_errno_t e = __wasi_fd_close(fd);
  if (e) { errno = e; return -1; }
  return 0;
}

// ── the strong libc overrides ────────────────────────────────────────────────
extern "C" {

int stat(const char* path, struct stat* st) {
  if (!is_mounted(path)) return sysret(__syscall_stat64(path, st));
  DBG("stat %s", path);
  bool is_dir; int64_t size;
  if (mac_stat(path, &is_dir, &size) < 0) return -1;
  fill_stat(st, is_dir, size);
  return 0;
}
int lstat(const char* path, struct stat* st) {
  if (!is_mounted(path)) return sysret(__syscall_lstat64(path, st));
  return stat(path, st); // no symlinks in the VFS
}
int fstat(int fd, struct stat* st) {
  if (!is_pc_fd(fd)) return sysret(__syscall_fstat64(fd, st));
  PcFd* f = get_fd(fd);
  if (!f) { errno = EBADF; return -1; }
  bool is_dir; int64_t size;
  if (mac_stat(f->path, &is_dir, &size) < 0) return -1;
  fill_stat(st, is_dir, size);
  return 0;
}
int access(const char* path, int mode) {
  if (!is_mounted(path)) return sysret(__syscall_access(path, mode));
  bool is_dir; int64_t size;
  return mac_stat(path, &is_dir, &size);
}
// boost::filesystem's status() uses fstatat(AT_FDCWD, path, ...), not stat — so
// exists()/is_directory()/is_regular_file() land here for absolute /mac paths.
int fstatat(int dirfd_, const char* path, struct stat* st, int flags) {
  if (path && path[0] == '/' && is_mounted(path)) { return stat(path, st); }
  // emscripten's __syscall_newfstatat rejects flags beyond AT_SYMLINK_NOFOLLOW/
  // AT_EMPTY_PATH — boost passes AT_NO_AUTOMOUNT (0x800), which traps the wasm.
  // Strip the unsupported bits (they're no-ops in a browser FS anyway).
  return sysret(__syscall_newfstatat(dirfd_, path, st, flags & (AT_SYMLINK_NOFOLLOW | AT_EMPTY_PATH)));
}

int open(const char* path, int flags, ...) {
  va_list ap; va_start(ap, flags);
  int mode = va_arg(ap, int); va_end(ap);
  if (!is_mounted(path)) return sysret(__syscall_openat(AT_FDCWD_, path, flags, mode));
  const char* rel = path;
  bool writable = (flags & (O_WRONLY | O_RDWR)) != 0;
  DBG("open %s flags=0x%x%s", path, flags, writable ? " (w)" : "");
  bool is_dir = false; int64_t size = 0;
  bool exists = mac_stat(rel, &is_dir, &size) == 0;
  if (is_dir) {
    // A directory fd — boost opens with O_DIRECTORY then fdopendir()s it. Hand
    // back a pc-fd marked as a dir; reads/writes on it fail, fdopendir lists it.
    DBG("open dir %s", path);
    return alloc_fd(rel, false, true);
  }
  if (!exists) {
    if (!(flags & O_CREAT)) { errno = ENOENT; return -1; }
    int32_t wrote;
    if (pc_vfs_call(OP_WRITE, rel, 0, 0, "", 0, nullptr, 0, &wrote) < 0) return -1;
  } else if ((flags & O_TRUNC) && writable) {
    if (pc_vfs_call(OP_TRUNCATE, rel, 0, 0, nullptr, 0, nullptr, 0, nullptr) < 0) return -1;
  }
  int fd = alloc_fd(rel, writable, false);
  if (fd < 0) return -1;
  if ((flags & O_APPEND) && exists) g_fds[fd - PCVFS_FD_BASE].offset = size;
  return fd;
}
int openat(int dirfd, const char* path, int flags, ...) {
  va_list ap; va_start(ap, flags);
  int mode = va_arg(ap, int); va_end(ap);
  if (path && path[0] == '/' && is_mounted(path)) return open(path, flags, mode);
  return sysret(__syscall_openat(dirfd, path, flags, mode));
}
int close(int fd) {
  if (!is_pc_fd(fd)) return real_close(fd);
  PcFd* f = get_fd(fd);
  if (f) { DBG("close %s", f->path); f->used = false; }
  return 0;
}
ssize_t read(int fd, void* buf, size_t n) {
  if (!is_pc_fd(fd)) return real_read(fd, buf, n);
  PcFd* f = get_fd(fd);
  if (!f) { errno = EBADF; return -1; }
  size_t done = 0;
  while (done < n) {
    int want = (int)((n - done) < (size_t)PC_VFS_DATA_BYTES ? (n - done) : (size_t)PC_VFS_DATA_BYTES);
    int got = pc_vfs_call(OP_READ, f->path, (int32_t)(f->offset + done), want,
                          nullptr, 0, (char*)buf + done, want, nullptr);
    DBG("read %s off=%lld want=%d got=%d", f->path, (long long)(f->offset + done), want, got);
    if (got < 0) return done ? (ssize_t)done : -1;
    done += got;
    if (got < want) break; // EOF
  }
  f->offset += done;
  return (ssize_t)done;
}
ssize_t write(int fd, const void* buf, size_t n) {
  if (!is_pc_fd(fd)) return real_write(fd, buf, n);
  PcFd* f = get_fd(fd);
  if (!f) { errno = EBADF; return -1; }
  size_t done = 0;
  while (done < n) {
    int chunk = (int)((n - done) < (size_t)PC_VFS_DATA_BYTES ? (n - done) : (size_t)PC_VFS_DATA_BYTES);
    int32_t wrote = 0;
    int r = pc_vfs_call(OP_WRITE, f->path, (int32_t)(f->offset + done), chunk,
                        (const char*)buf + done, chunk, nullptr, 0, &wrote);
    if (r < 0) return done ? (ssize_t)done : -1;
    done += wrote;
    if (wrote < chunk) break;
  }
  f->offset += done;
  return (ssize_t)done;
}
// musl's buffered stdio (fread/fwrite — what std::ifstream/boost::filesystem::
// ifstream use to read forks) goes through readv/writev, NOT read/write. struct
// iovec and __wasi_iovec_t share layout, so real fds forward by a cast.
ssize_t readv(int fd, const struct iovec* iov, int iovcnt) {
  DBG("readv fd=%d pc=%d iovcnt=%d", fd, (int)is_pc_fd(fd), iovcnt);
  if (!is_pc_fd(fd)) {
    size_t got = 0;
    __wasi_errno_t e = __wasi_fd_read(fd, (const __wasi_iovec_t*)iov, iovcnt, &got);
    if (e) { errno = e; return -1; }
    return (ssize_t)got;
  }
  ssize_t total = 0;
  for (int i = 0; i < iovcnt; i++) {
    if (iov[i].iov_len == 0) continue;
    ssize_t r = read(fd, iov[i].iov_base, iov[i].iov_len);
    if (r < 0) return total ? total : -1;
    total += r;
    if ((size_t)r < iov[i].iov_len) break; // short read / EOF
  }
  return total;
}
ssize_t writev(int fd, const struct iovec* iov, int iovcnt) {
  if (!is_pc_fd(fd)) {
    size_t put = 0;
    __wasi_errno_t e = __wasi_fd_write(fd, (const __wasi_ciovec_t*)iov, iovcnt, &put);
    if (e) { errno = e; return -1; }
    return (ssize_t)put;
  }
  ssize_t total = 0;
  for (int i = 0; i < iovcnt; i++) {
    if (iov[i].iov_len == 0) continue;
    ssize_t r = write(fd, iov[i].iov_base, iov[i].iov_len);
    if (r < 0) return total ? total : -1;
    total += r;
    if ((size_t)r < iov[i].iov_len) break;
  }
  return total;
}
off_t lseek(int fd, off_t off, int whence) {
  if (!is_pc_fd(fd)) return real_lseek(fd, off, whence);
  PcFd* f = get_fd(fd);
  if (!f) { errno = EBADF; return -1; }
  int64_t base = 0;
  if (whence == SEEK_SET) base = 0;
  else if (whence == SEEK_CUR) base = f->offset;
  else if (whence == SEEK_END) {
    bool is_dir; int64_t size;
    if (mac_stat(f->path, &is_dir, &size) < 0) return -1;
    base = size;
  } else { errno = EINVAL; return -1; }
  f->offset = base + off;
  return (off_t)f->offset;
}
int ftruncate(int fd, off_t len) {
  if (!is_pc_fd(fd)) return sysret(__syscall_ftruncate64(fd, len));
  PcFd* f = get_fd(fd);
  if (!f) { errno = EBADF; return -1; }
  return pc_vfs_call(OP_TRUNCATE, f->path, 0, (int32_t)len, nullptr, 0, nullptr, 0, nullptr) < 0 ? -1 : 0;
}
int truncate(const char* path, off_t len) {
  if (!is_mounted(path)) return sysret(__syscall_truncate64(path, len));
  return pc_vfs_call(OP_TRUNCATE, path, 0, (int32_t)len, nullptr, 0, nullptr, 0, nullptr) < 0 ? -1 : 0;
}

int mkdir(const char* path, mode_t mode) {
  if (!is_mounted(path)) return sysret(__syscall_mkdirat(AT_FDCWD_, path, mode));
  DBG("mkdir %s", path);
  return pc_vfs_call(OP_MKDIR, path, 0, 0, nullptr, 0, nullptr, 0, nullptr) < 0 ? -1 : 0;
}
int rmdir(const char* path) {
  if (!is_mounted(path)) return sysret(__syscall_rmdir(path));
  return pc_vfs_call(OP_REMOVE, path, 0, 0, nullptr, 0, nullptr, 0, nullptr) < 0 ? -1 : 0;
}
int unlink(const char* path) {
  if (!is_mounted(path)) return sysret(__syscall_unlinkat(AT_FDCWD_, path, 0));
  DBG("unlink %s", path);
  return pc_vfs_call(OP_REMOVE, path, 0, 0, nullptr, 0, nullptr, 0, nullptr) < 0 ? -1 : 0;
}
int rename(const char* from, const char* to) {
  bool fm = is_mounted(from), tm = is_mounted(to);
  if (!fm && !tm) return sysret(__syscall_renameat(AT_FDCWD_, from, AT_FDCWD_, to));
  if (fm != tm) { errno = EXDEV; return -1; } // cross-device: caller must copy
  DBG("rename %s -> %s", from, to);
  const char* rto = to;
  int dst_len = (int)strlen(rto);
  return pc_vfs_call(OP_MOVE, from, 0, dst_len, rto, dst_len, nullptr, 0, nullptr) < 0 ? -1 : 0;
}

// -- directory iteration (via --wrap: opendir/readdir/closedir/rewinddir are
//    pure-musl C wrappers, so unlike the proxied syscalls above, --wrap DOES
//    intercept them under PROXY_TO_PTHREAD and __real_* forwards real dirs as
//    genuine musl DIRs — dirfd()/*at() status work unchanged). --
// Build a /mac listing DIR by OP_LIST of `rel` (the mount-relative dir path).
// The servicer returns JSON: [{"name":"x","type":"file"|"dir"}, ...].
static DIR* build_pc_dir(const char* rel) {
  static char listbuf[PC_VFS_DATA_BYTES + 1];
  int n = pc_vfs_call(OP_LIST, rel, 0, 0, nullptr, 0, listbuf, PC_VFS_DATA_BYTES, nullptr);
  if (n < 0) return nullptr;
  listbuf[n] = '\0';
  PcDir* dir = alloc_dir();
  if (!dir) { errno = EMFILE; return nullptr; }
  int cap = 0;
  for (const char* p = listbuf; (p = strstr(p, "\"name\":")); p += 7) cap++;
  dir->ents = cap ? (PcDirEnt*)calloc(cap, sizeof(PcDirEnt)) : nullptr;
  const char* p = listbuf;
  while ((p = strstr(p, "\"name\":\"")) && dir->count < cap) {
    p += 8;
    const char* end = strchr(p, '"');
    if (!end) break;
    int len = (int)(end - p);
    if (len > 255) len = 255;
    memcpy(dir->ents[dir->count].name, p, len);
    dir->ents[dir->count].name[len] = '\0';
    const char* t = strstr(end, "\"type\":\"");
    dir->ents[dir->count].is_dir = t && strncmp(t + 8, "dir", 3) == 0;
    dir->count++;
    p = end + 1;
  }
  return reinterpret_cast<DIR*>(dir);
}
DIR* __real_opendir(const char*);
DIR* __wrap_opendir(const char* path) {
  if (!is_mounted(path)) return __real_opendir(path);
  DBG("opendir %s", path);
  return build_pc_dir(path);
}
// boost's primary path: open(dir, O_DIRECTORY) then fdopendir(fd). For a /mac
// dir fd, build the listing from the fd's remembered path and release the fd.
DIR* __real_fdopendir(int);
DIR* __wrap_fdopendir(int fd) {
  if (!is_pc_fd(fd)) return __real_fdopendir(fd);
  PcFd* f = get_fd(fd);
  if (!f || !f->is_dir) { errno = ENOTDIR; return nullptr; }
  DBG("fdopendir %s", f->path);
  DIR* d = build_pc_dir(f->path);
  f->used = false; // fdopendir consumes the fd
  return d;
}
struct dirent* __real_readdir(DIR*);
struct dirent* __wrap_readdir(DIR* d) {
  if (!is_pc_dir(d)) return __real_readdir(d);
  PcDir* dir = reinterpret_cast<PcDir*>(d);
  if (dir->pos >= dir->count) return nullptr;
  PcDirEnt& e = dir->ents[dir->pos++];
  memset(&dir->out, 0, sizeof(dir->out));
  dir->out.d_ino = dir->pos;
  dir->out.d_type = e.is_dir ? DT_DIR : DT_REG; // boost uses this, skips fstatat
  strncpy(dir->out.d_name, e.name, sizeof(dir->out.d_name) - 1);
  return &dir->out;
}
// boost selects readdir_r over readdir when _SC_THREAD_SAFE_FUNCTIONS >= 0
// (true on emscripten), so this — not __wrap_readdir — is its real read path.
int __real_readdir_r(DIR*, struct dirent*, struct dirent**);
int __wrap_readdir_r(DIR* d, struct dirent* entry, struct dirent** result) {
  if (!is_pc_dir(d)) return __real_readdir_r(d, entry, result);
  PcDir* dir = reinterpret_cast<PcDir*>(d);
  if (dir->pos >= dir->count) { *result = nullptr; return 0; }
  PcDirEnt& e = dir->ents[dir->pos++];
  memset(entry, 0, sizeof(*entry));
  entry->d_ino = dir->pos;
  entry->d_type = e.is_dir ? DT_DIR : DT_REG;
  strncpy(entry->d_name, e.name, sizeof(entry->d_name) - 1);
  *result = entry;
  return 0;
}
int __real_closedir(DIR*);
int __wrap_closedir(DIR* d) {
  if (!is_pc_dir(d)) return __real_closedir(d);
  PcDir* dir = reinterpret_cast<PcDir*>(d);
  free(dir->ents);
  dir->used = false;
  return 0;
}
void __real_rewinddir(DIR*);
void __wrap_rewinddir(DIR* d) {
  if (!is_pc_dir(d)) { __real_rewinddir(d); return; }
  reinterpret_cast<PcDir*>(d)->pos = 0;
}

} // extern "C"
