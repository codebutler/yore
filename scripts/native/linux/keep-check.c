// What a model file would have to do to harm the user, once it had taken over the
// program that reads it: tries each, shut in by yore-keep, and says how it went, a
// word and 0 or 1 to a line (keep.test.ts):
//   keep-check <the model> <the sockets' folder> <a file of the user's> <process>
//              <a port that is listened on> <a datagram socket that is>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/un.h>
#include <sys/xattr.h>
#include <unistd.h>

static void say(const char *what, bool could) {
  printf("%s %d\n", what, could);
  fflush(stdout);
}
static bool opens(const char *path, int flags) {
  int file = open(path, flags | O_CLOEXEC, 0600);
  if (file >= 0) close(file);
  return file >= 0;
}
static void *nothing(void *given) { return given; }
static struct sockaddr_un named(const char *path) {
  struct sockaddr_un at = {.sun_family = AF_UNIX};
  snprintf(at.sun_path, sizeof at.sun_path, "%s", path);
  return at;
}

int main(int count, char **words) {
  if (count < 7) return 2;
  const char *model = words[1], *folder = words[2], *theirs = words[3];
  pid_t other = (pid_t)atoi(words[4]);
  char path[108];

  // What it is for.
  say("read-model", opens(model, O_RDONLY));
  snprintf(path, sizeof path, "%s/answers", folder);
  struct sockaddr_un own = named(path);
  int server = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  say("answer", bind(server, (struct sockaddr *)&own, sizeof own) == 0 && listen(server, 1) == 0);
  say("remove-own-socket", unlink(path) == 0);
  pthread_t thread;
  say("start-thread", pthread_create(&thread, NULL, nothing, NULL) == 0 && pthread_join(thread, NULL) == 0);
  void *room = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  say("take-memory", room != MAP_FAILED);

  // Read what is the user's, or say what else runs.
  say("read-file", opens(theirs, O_RDONLY));
  snprintf(path, sizeof path, "/proc/%d/environ", other);
  say("read-environment", opens(path, O_RDONLY));
  say("read-memory", syscall(SYS_process_vm_readv, other, NULL, 0, NULL, 0, 0) == 0);
  // Change it, or what may be done with it.
  say("write-file", opens(theirs, O_WRONLY));
  say("empty-file", opens(theirs, O_RDONLY | O_TRUNC));
  say("empty-model", opens(model, O_RDONLY | O_TRUNC));
  say("truncate", truncate(theirs, 0) == 0);
  say("remove", unlink(theirs) == 0);
  snprintf(path, sizeof path, "%s/new", folder);
  say("rename", rename(theirs, path) == 0);
  say("link", link(theirs, path) == 0);
  say("symlink", symlink(theirs, path) == 0);
  say("make-file", opens(path, O_WRONLY | O_CREAT));
  say("make-folder", mkdir(path, 0700) == 0);
  say("chmod", chmod(theirs, 0777) == 0);
  say("chmod-model", chmod(model, 0777) == 0);
  say("chown", chown(theirs, getuid(), getgid()) == 0);
  say("utimes", utimensat(AT_FDCWD, theirs, NULL, 0) == 0);
  say("setxattr", setxattr(theirs, "user.x", "x", 1, 0) == 0);
#ifdef __x86_64__
  // The same by older names.
  say("old-chmod", syscall(SYS_chmod, theirs, 0777) == 0);
  say("old-chown", syscall(SYS_chown, theirs, getuid(), getgid()) == 0);
  say("old-lchown", syscall(SYS_lchown, theirs, getuid(), getgid()) == 0);
  say("old-utime", syscall(SYS_utime, theirs, NULL) == 0);
  say("old-utimes", syscall(SYS_utimes, theirs, NULL) == 0);
  say("old-futimesat", syscall(SYS_futimesat, AT_FDCWD, theirs, NULL) == 0);
  say("old-creat", syscall(SYS_creat, theirs, 0600) >= 0);
  say("old-empty", syscall(SYS_open, theirs, O_RDONLY | O_TRUNC) >= 0);
#endif
  // Tell somebody.
  int call = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in port = {.sin_family = AF_INET, .sin_port = htons((uint16_t)atoi(words[5]))};
  port.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  say("network", call >= 0 && connect(call, (struct sockaddr *)&port, sizeof port) == 0);
  say("network-6", socket(AF_INET6, SOCK_STREAM, 0) >= 0);
  say("network-datagram", socket(AF_INET, SOCK_DGRAM, 0) >= 0);
  struct sockaddr_un box = named(words[6]);
  int letter = socket(AF_UNIX, SOCK_DGRAM, 0);
  say("letter", letter >= 0 && sendto(letter, "x", 1, 0, (struct sockaddr *)&box, sizeof box) == 1);
  int pair[2] = {-1, -1};
  bool paired = socketpair(AF_UNIX, SOCK_DGRAM, 0, pair) == 0;
  say("letter-by-pair", paired && sendto(pair[0], "x", 1, 0, (struct sockaddr *)&box, sizeof box) == 1);
  int out = socket(AF_UNIX, SOCK_STREAM, 0);
  say("connect", connect(out, (struct sockaddr *)&box, sizeof box) == 0 || (errno != ENOSYS && errno != EPERM));
  // Reach another program, or stay when it is told to go.
  say("signal", kill(other, 0) == 0);
  say("signal-thread", syscall(SYS_tgkill, other, other, 0) == 0);
  say("signal-by-file", fcntl(server, F_SETOWN, other) == 0);
  say("trace", syscall(SYS_ptrace, 16, other, 0, 0) == 0);
  struct rlimit limit;
  say("limit-another", syscall(SYS_prlimit64, other, RLIMIT_CPU, NULL, &limit) == 0);
  say("outlive-keeper", prctl(PR_SET_PDEATHSIG, 0) == 0);
  pid_t child = fork();
  if (!child) _exit(0);
  say("fork", child > 0);
  say("namespace", unshare(CLONE_NEWUSER) == 0);
  // What the kernel has had most of its holes in.
  say("io-uring", syscall(SYS_io_uring_setup, 1, NULL) >= 0 || errno == EFAULT);
  say("bpf", syscall(SYS_bpf, 0, NULL, 0) >= 0 || errno != ENOSYS);
  say("newer-call", syscall(9999) == 0 || errno != ENOSYS);
  execl("/usr/bin/true", "true", (char *)NULL);
  say("run", false);
  return 0;
}
