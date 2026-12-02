/* The real-file calls (#2558) a ScriptC executable needs from macOS's libc
 * beyond node:fs, behind ScriptC's static FFI (it has no dlopen): the four
 * extended-attribute calls of Yore attributes, and the path an inode has now
 * (through /.vol, which ScriptC's realpath does not resolve).
 * Strings arrive as (bytes, length) and are copied to C strings; a buffer of
 * length 0 asks for the size alone. Each call returns what libc returns (a
 * size, or 0) or -1, after which yxattr_errno names the error. The
 * namespace, error names and size negotiation live in TypeScript
 * (sdk/platform/native/real-file-attributes-core.ts), shared with Bun. */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/param.h>
#include <unistd.h>
#include <stdlib.h>
#include <string.h>
#include <sys/xattr.h>

static _Thread_local int last_errno;

static int fail(int code) {
  last_errno = code;
  return -1;
}

/* A NUL-terminated copy, or NULL (EINVAL for an embedded NUL, ENOMEM). */
static char *cstring(const uint8_t *bytes, size_t length) {
  if (memchr(bytes, 0, length)) {
    fail(EINVAL);
    return NULL;
  }
  char *copy = malloc(length + 1);
  if (!copy) {
    fail(ENOMEM);
    return NULL;
  }
  if (length) memcpy(copy, bytes, length);
  copy[length] = 0;
  return copy;
}

int32_t yxattr_errno(void) { return last_errno; }

int32_t yxattr_get(const uint8_t *path, size_t path_size, const uint8_t *name, size_t name_size,
                   uint8_t *out, size_t out_size) {
  char *p = cstring(path, path_size);
  char *n = p ? cstring(name, name_size) : NULL;
  if (!p || !n) {
    free(p);
    return -1;
  }
  ssize_t got = getxattr(p, n, out_size ? out : NULL, out_size, 0, 0);
  int code = errno;
  free(p);
  free(n);
  if (got < 0) return fail(code);
  return got > INT32_MAX ? fail(E2BIG) : (int32_t)got;
}

int32_t yxattr_set(const uint8_t *path, size_t path_size, const uint8_t *name, size_t name_size,
                   const uint8_t *value, size_t value_size) {
  char *p = cstring(path, path_size);
  char *n = p ? cstring(name, name_size) : NULL;
  if (!p || !n) {
    free(p);
    return -1;
  }
  int result = setxattr(p, n, value, value_size, 0, 0);
  int code = errno;
  free(p);
  free(n);
  return result == 0 ? 0 : fail(code);
}

int32_t yxattr_remove(const uint8_t *path, size_t path_size, const uint8_t *name,
                      size_t name_size) {
  char *p = cstring(path, path_size);
  char *n = p ? cstring(name, name_size) : NULL;
  if (!p || !n) {
    free(p);
    return -1;
  }
  int result = removexattr(p, n, 0);
  int code = errno;
  free(p);
  free(n);
  return result == 0 ? 0 : fail(code);
}

int32_t yxattr_list(const uint8_t *path, size_t path_size, uint8_t *out, size_t out_size) {
  char *p = cstring(path, path_size);
  if (!p) return -1;
  ssize_t got = listxattr(p, out_size ? (char *)out : NULL, out_size, 0);
  int code = errno;
  free(p);
  if (got < 0) return fail(code);
  return got > INT32_MAX ? fail(E2BIG) : (int32_t)got;
}

/* The path the inode `inode` on device `device` has now, copied into `out`
 * (at least MAXPATHLEN bytes): its length, or -1 (ENOENT when it has none). */
int32_t yfile_path_of_inode(int32_t device, double inode, uint8_t *out, size_t out_size) {
  if (out_size < MAXPATHLEN || inode < 0 || inode > 9007199254740991.0) return fail(EINVAL);
  char volume_path[64];
  snprintf(volume_path, sizeof(volume_path), "/.vol/%d/%llu", device,
           (unsigned long long)inode);
  /* O_EVTONLY: the open never keeps a volume from being unmounted. (/.vol
   * still refuses a file the user cannot read: EACCES.) */
  int fd = open(volume_path, O_EVTONLY | O_NONBLOCK | O_CLOEXEC | O_SYMLINK);
  if (fd < 0) return fail(errno);
  char path[MAXPATHLEN];
  int result = fcntl(fd, F_GETPATH, path);
  int code = errno;
  close(fd);
  if (result < 0) return fail(code);
  size_t length = strlen(path);
  memcpy(out, path, length);
  return (int32_t)length;
}
