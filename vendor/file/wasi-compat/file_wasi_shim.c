/* Stub bodies for the fork-path-only symbols (see file_wasi_shim.h). WASI has
 * no subprocesses, so these can never be legitimately reached on the wasm
 * guest — libmagic only calls them from its HAVE_FORK decompression code,
 * which is compiled out. They exist so the dead references in compress.o link. */
#include <errno.h>
#include <stdlib.h>
#include <unistd.h>
#include "file_wasi_shim.h"

/* wasi-libc's emulated cwd defaults to "/" and a WASI host can't set it
 * directly, so chdir to PWD (injected by the host = the terminal cwd) at
 * startup — same trick as vendor/coreutils + vendor/busybox's
 * wasi-pwd-chdir.patch, so `file relative/path` resolves against the shell's
 * cwd. Runs before main() (constructor). */
__attribute__((constructor)) static void cb_file_chdir_pwd(void) {
  const char *pwd = getenv("PWD");
  if (pwd != NULL && pwd[0] == '/') {
    (void)chdir(pwd);
  }
}

int dup2(int oldfd, int newfd) {
  (void)oldfd; (void)newfd;
  errno = ENOSYS;
  return -1;
}

char *mktemp(char *template) {
  /* Never reached; return the template unmodified. */
  return template;
}

int pipe(int fds[2]) {
  (void)fds;
  errno = ENOSYS;
  return -1;
}
