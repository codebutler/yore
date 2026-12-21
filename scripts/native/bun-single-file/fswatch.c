// Write tracer for the single-file probe: an interposer loaded with
// DYLD_INSERT_LIBRARIES that logs every filesystem call that could write, and
// every open of a path under /Users, to stderr with its result. fs_usage needs
// root; this does not. It only loads into a binary without the hardened
// runtime (an ad-hoc signed Bun executable qualifies).
//
// sandbox-exec is a SIP-protected binary, so dyld drops DYLD_* variables when
// it starts. Set the variable inside the sandbox instead:
//   sandbox-exec -f p.sb /usr/bin/env DYLD_INSERT_LIBRARIES=libfswatch.dylib ./exe
//
// Build: xcrun clang -O2 -dynamiclib fswatch.c -o libfswatch.dylib
#include <copyfile.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/clonefile.h>
#include <sys/stat.h>
#include <unistd.h>

#define DYLD_INTERPOSE(_r, _e)                                                                   \
  __attribute__((used)) static struct {                                                         \
    const void *r;                                                                              \
    const void *e;                                                                              \
  } _interpose_##_e __attribute__((section("__DATA,__interpose"))) = {                          \
      (const void *)(unsigned long)&_r, (const void *)(unsigned long)&_e};

static void note(const char *op, const char *path, int rc) {
  int e = errno;
  char buf[1200];
  int n = snprintf(buf, sizeof buf, "[fswatch] %s %s -> %d%s%s\n", op, path ? path : "(null)", rc,
                   rc < 0 ? " " : "", rc < 0 ? strerror(e) : "");
  write(2, buf, n > 0 && n < (int)sizeof buf ? (size_t)n : sizeof buf - 1);
  errno = e;
}
static int writes(int flags) { return (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) != 0; }
static int watched(const char *p) { return p && strncmp(p, "/Users/", 7) == 0; }
static int mode_of(int flags, va_list ap) { return (flags & O_CREAT) ? va_arg(ap, int) : 0; }
static void opened(const char *op, const char *p, int flags, int rc) {
  char name[32];
  if (writes(flags)) {
    snprintf(name, sizeof name, "%s-write", op);
    note(name, p, rc);
  } else if (watched(p)) {
    snprintf(name, sizeof name, "%s-read", op);
    note(name, p, rc);
  }
}

// Bun's own file layer calls the $NOCANCEL variants directly.
extern int open_nc(const char *, int, ...) __asm("_open$NOCANCEL");
extern int openat_nc(int, const char *, int, ...) __asm("_openat$NOCANCEL");

static int my_open(const char *p, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  int mode = mode_of(flags, ap);
  va_end(ap);
  int rc = open(p, flags, mode);
  opened("open", p, flags, rc);
  return rc;
}
static int my_open_nc(const char *p, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  int mode = mode_of(flags, ap);
  va_end(ap);
  int rc = open_nc(p, flags, mode);
  opened("open", p, flags, rc);
  return rc;
}
static int my_openat(int fd, const char *p, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  int mode = mode_of(flags, ap);
  va_end(ap);
  int rc = openat(fd, p, flags, mode);
  opened("openat", p, flags, rc);
  return rc;
}
static int my_openat_nc(int fd, const char *p, int flags, ...) {
  va_list ap;
  va_start(ap, flags);
  int mode = mode_of(flags, ap);
  va_end(ap);
  int rc = openat_nc(fd, p, flags, mode);
  opened("openat", p, flags, rc);
  return rc;
}
static int my_mkdir(const char *p, mode_t m) { int rc = mkdir(p, m); note("mkdir", p, rc); return rc; }
static int my_mkdirat(int fd, const char *p, mode_t m) { int rc = mkdirat(fd, p, m); note("mkdirat", p, rc); return rc; }
static int my_rename(const char *a, const char *b) { int rc = rename(a, b); note("rename", b, rc); return rc; }
static int my_renameat(int fa, const char *a, int fb, const char *b) { int rc = renameat(fa, a, fb, b); note("renameat", b, rc); return rc; }
static int my_unlink(const char *p) { int rc = unlink(p); note("unlink", p, rc); return rc; }
static int my_unlinkat(int fd, const char *p, int f) { int rc = unlinkat(fd, p, f); note("unlinkat", p, rc); return rc; }
static int my_rmdir(const char *p) { int rc = rmdir(p); note("rmdir", p, rc); return rc; }
static int my_symlink(const char *a, const char *b) { int rc = symlink(a, b); note("symlink", b, rc); return rc; }
static int my_truncate(const char *p, off_t l) { int rc = truncate(p, l); note("truncate", p, rc); return rc; }
static int my_mkstemp(char *t) { int rc = mkstemp(t); note("mkstemp", t, rc); return rc; }
static int my_mkstemps(char *t, int s) { int rc = mkstemps(t, s); note("mkstemps", t, rc); return rc; }
static char *my_mkdtemp(char *t) { char *r = mkdtemp(t); note("mkdtemp", t, r ? 0 : -1); return r; }
static int my_clonefile(const char *a, const char *b, uint32_t f) { int rc = clonefile(a, b, f); note("clonefile", b, rc); return rc; }
static int my_copyfile(const char *a, const char *b, copyfile_state_t s, copyfile_flags_t f) { int rc = copyfile(a, b, s, f); note("copyfile", b, rc); return rc; }

DYLD_INTERPOSE(my_open, open)
DYLD_INTERPOSE(my_open_nc, open_nc)
DYLD_INTERPOSE(my_openat, openat)
DYLD_INTERPOSE(my_openat_nc, openat_nc)
DYLD_INTERPOSE(my_mkdir, mkdir)
DYLD_INTERPOSE(my_mkdirat, mkdirat)
DYLD_INTERPOSE(my_rename, rename)
DYLD_INTERPOSE(my_renameat, renameat)
DYLD_INTERPOSE(my_unlink, unlink)
DYLD_INTERPOSE(my_unlinkat, unlinkat)
DYLD_INTERPOSE(my_rmdir, rmdir)
DYLD_INTERPOSE(my_symlink, symlink)
DYLD_INTERPOSE(my_truncate, truncate)
DYLD_INTERPOSE(my_mkstemp, mkstemp)
DYLD_INTERPOSE(my_mkstemps, mkstemps)
DYLD_INTERPOSE(my_mkdtemp, mkdtemp)
DYLD_INTERPOSE(my_clonefile, clonefile)
DYLD_INTERPOSE(my_copyfile, copyfile)
