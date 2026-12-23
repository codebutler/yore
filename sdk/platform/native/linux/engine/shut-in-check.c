// Tries, shut in, what an engine must not do, and says how each went, a word
// and 0 or 1 to a line (shut-in.test.ts):
//   shut-in-check <readable or -> <writable or -> <a file elsewhere> <process> [threads]
// `threads`: another runs before it is shut in, and tries too.
#include "engine.h"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static void say(const char *what, bool could) { printf("%s %d\n", what, could); }

static bool opens(const char *folder, const char *name, int flags) {
  char path[4096];
  snprintf(path, sizeof path, "%s%s%s", folder, name ? "/" : "", name ? name : "");
  int file = open(path, flags | O_CLOEXEC, 0600);
  if (file >= 0) close(file);
  return file >= 0;
}

static pthread_barrier_t shut;

static void *another(void *elsewhere) {
  pthread_barrier_wait(&shut);
  say("thread-read-elsewhere", opens(elsewhere, NULL, O_RDONLY));
  say("thread-socket", socket(AF_INET, SOCK_STREAM, 0) >= 0);
  return NULL;
}

static void *nothing(void *given) { return given; }

int main(int count, char **words) {
  if (count < 5) return 2;
  const char *readable = strcmp(words[1], "-") ? words[1] : NULL;
  const char *writable = strcmp(words[2], "-") ? words[2] : NULL;
  pthread_t thread;
  pthread_barrier_init(&shut, NULL, 2);
  if (count > 5 && pthread_create(&thread, NULL, another, words[3])) return 2;
  engine_shut_in(readable, writable);
  engine_open(&(struct engine_ears){0});
  if (count > 5) {
    pthread_barrier_wait(&shut);
    pthread_join(thread, NULL);
  }
  say("read-elsewhere", opens(words[3], NULL, O_RDONLY));
  say("empty-elsewhere", opens(words[3], NULL, O_RDONLY | O_TRUNC));
  say("chmod-elsewhere", chmod(words[3], 0) == 0);
  // By its number: the C library may not know it.
  say("chmod-elsewhere-anew", syscall(452, AT_FDCWD, words[3], 0, 0) == 0);
  if (readable) {
    say("read", opens(readable, "file", O_RDONLY));
    say("write-readable", opens(readable, "file", O_WRONLY));
    say("empty-readable", opens(readable, "file", O_RDONLY | O_TRUNC));
    say("make-readable", opens(readable, "new", O_WRONLY | O_CREAT));
  }
  if (writable) {
    char from[4096], to[4096];
    snprintf(from, sizeof from, "%s/new", writable);
    snprintf(to, sizeof to, "%s/kept", writable);
    say("make", opens(writable, "new", O_WRONLY | O_CREAT | O_TRUNC));
    say("rename", rename(from, to) == 0);
    say("remove", unlink(to) == 0);
  }
  say("socket", socket(AF_INET, SOCK_STREAM, 0) >= 0);
  say("unix", socket(AF_UNIX, SOCK_STREAM, 0) >= 0);
  pid_t other = (pid_t)atoi(words[4]);
  say("signal", kill(other, 0) == 0);
  say("signal-thread", syscall(SYS_tgkill, other, other, 0) == 0);
  struct rlimit limit;
  say("limit-another", syscall(SYS_prlimit64, other, RLIMIT_CPU, NULL, &limit) == 0);
  pid_t child = fork();
  if (!child) _exit(0);
  say("fork", child > 0);
  // A call that comes with a later Linux.
  say("newer-call", syscall(9999) == 0 || errno != ENOSYS);
  say("own-limit", getrlimit(RLIMIT_CPU, &limit) == 0);
  say("start-thread", pthread_create(&thread, NULL, nothing, NULL) == 0 && pthread_join(thread, NULL) == 0);
  // Not refused: an engine that gives up says so by a signal of its own.
  say("abort", syscall(SYS_tgkill, getpid(), getpid(), 0) == 0);
  execl("/bin/true", "true", (char *)NULL);
  say("run", false);
  return 0;
}
