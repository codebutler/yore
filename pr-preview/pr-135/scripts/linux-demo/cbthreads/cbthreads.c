/* cbthreads.c — pthreads + file-locking smoke test for the linux-wasm guest
 * (the N2 feasibility gates, docs/linux.md §3). Exercises:
 *   - pthread_create/join with return values + shared-memory atomics. This was
 *     broken until the musl clone-varargs fix (patches/musl-0001): the wrapper
 *     only extracted tls/ctid for CLONE_CHILD_SETTID, so pthread_create's flag
 *     set (CLONE_SETTLS|CLONE_CHILD_CLEARTID) got TP=0 — pthread_self()=NULL,
 *     and __pthread_exit's lone-thread check exit(0)'d the whole process — and
 *     a NULL ctid, so joins never woke.
 *   - flock + fcntl(F_SETLK), which need CONFIG_FILE_LOCKING=y.
 * Markers go straight to fd 1 via write() so output is buffering-independent.
 * Built with the same recipe as ../cbhello (see build.sh; main MUST be
 * main(int, char**) — a main(void) signature takes a broken crt path).
 */
#include <unistd.h>
#include <pthread.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/file.h>

static void mark(const char *s) { write(1, s, strlen(s)); }
static volatile long counter = 0;

static void *worker(void *a) {
  mark(a ? "T2_ENTER\n" : "T1_ENTER\n");
  for (int i = 0; i < 200000; i++) __sync_fetch_and_add(&counter, 1);
  return (void *)42;
}

static void marknum(const char *pre, long v) {
  char b[32]; char *p = b; while (*pre) *p++ = *pre++;
  if (v == 0) *p++ = '0';
  char d[12]; int n = 0;
  while (v > 0) { d[n++] = '0' + (v % 10); v /= 10; }
  while (n) *p++ = d[--n];
  write(1, b, p - b);
}

/* flock and fcntl probe SEPARATE files: on 9P, v9fs emulates flock as a
 * POSIX whole-file lock (9P has only byte-range locks), so a held flock
 * conflicts (EAGAIN) with a same-file fcntl lock from a different owner —
 * correct kernel behavior, but not what this smoke test is after. */
static void test_lock(const char *dir, const char *tag) {
  char path[128]; char *p = path;
  const char *s2 = dir; while (*s2) *p++ = *s2++;
  const char *suf = "/cbt_flock"; const char *q = suf; while (*q) *p++ = *q++;
  *p = 0;
  mark(tag);
  int fd = open(path, O_CREAT | O_RDWR, 0644);
  if (fd < 0) { mark("_OPEN_FAIL\n"); return; }
  errno = 0;
  if (flock(fd, LOCK_EX | LOCK_NB) == 0) mark("_FLOCK_OK");
  else marknum("_FLOCK_E", errno);
  close(fd);

  p = path; s2 = dir; while (*s2) *p++ = *s2++;
  suf = "/cbt_fcntl"; q = suf; while (*q) *p++ = *q++;
  *p = 0;
  fd = open(path, O_CREAT | O_RDWR, 0644);
  if (fd < 0) { mark("_OPEN2_FAIL\n"); return; }
  struct flock fl;
  memset(&fl, 0, sizeof fl);
  fl.l_type = F_WRLCK;
  fl.l_whence = SEEK_SET;
  errno = 0;
  if (fcntl(fd, F_SETLK, &fl) == 0) mark("_FCNTL_OK\n");
  else { marknum("_FCNTL_E", errno); mark("\n"); }
  close(fd);
}

int main(int argc, char **argv) {
  (void)argc; (void)argv;
  mark("CBTHREADS_START\n");

  test_lock("", "LOCK_RAM");              /* root ramfs */
  test_lock("/mnt/pc/Home", "LOCK_9P");   /* the 9P mount */

  pthread_t t1, t2;
  if (pthread_create(&t1, 0, worker, 0)) { mark("CREATE_FAIL\n"); return 1; }
  if (pthread_create(&t2, 0, worker, (void *)1)) { mark("CREATE_FAIL\n"); return 1; }
  void *r1 = 0, *r2 = 0;
  pthread_join(t1, &r1); mark("JOINED_1\n");
  pthread_join(t2, &r2); mark("JOINED_2\n");
  mark(r1 == (void *)42 && r2 == (void *)42 ? "RETVALS_OK\n" : "RETVALS_BAD\n");
  mark(counter == 400000 ? "COUNTER_OK\n" : "COUNTER_BAD\n");
  mark("CBTHREADS_END\n");
  return 0;
}
