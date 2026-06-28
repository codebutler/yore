/* file_wasi_shim.h — declarations for POSIX functions wasi-libc omits that
 * file/libmagic references only on its fork-based (subprocess) decompression
 * path. That path is compiled out (HAVE_FORK undefined) but a few helpers
 * (file_pipe2file/file_pipe_closexec) are still compiled, so they need
 * prototypes; the bodies in file_wasi_shim.c are stubs that fail loudly if
 * ever reached. Force-included via -include. */
#ifndef FILE_WASI_SHIM_H
#define FILE_WASI_SHIM_H
#include <sys/types.h>
int dup2(int oldfd, int newfd);
int pipe(int fds[2]);
char *mktemp(char *template);
#endif
