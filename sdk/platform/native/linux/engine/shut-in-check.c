// Tries, shut in, what an engine must not do, and says how each went, a word
// and 0 or 1 to a line (shut-in.test.ts):
//   shut-in-check <readable or -> <writable or -> <a file elsewhere> <process>
#include "engine.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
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

int main(int count, char **words) {
  if (count < 5) return 2;
  const char *readable = strcmp(words[1], "-") ? words[1] : NULL;
  const char *writable = strcmp(words[2], "-") ? words[2] : NULL;
  engine_shut_in(readable, writable);
  engine_open(&(struct engine_ears){0});
  say("read-elsewhere", opens(words[3], NULL, O_RDONLY));
  say("empty-elsewhere", opens(words[3], NULL, O_RDONLY | O_TRUNC));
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
  // Not refused: an engine that gives up says so by a signal of its own.
  say("abort", syscall(SYS_tgkill, getpid(), getpid(), 0) == 0);
  execl("/bin/true", "true", (char *)NULL);
  say("run", false);
  return 0;
}
