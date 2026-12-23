// `yore-keep <program> [argument …]`: runs a program that must not outlive the
// one that started it. It holds the starter's end of its standard input: when
// that closes, however the starter ended, the program is told to end, and
// killed when it does not. The program itself dies with this one.
//
// It is for work in the background: it gives way to everything else, and when
// the computer runs out of memory it goes first.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/wait.h>
#include <unistd.h>

enum { GRACE_MS = 3000 };

static void become(char **argv, pid_t keeper, const sigset_t *signals) {
  prctl(PR_SET_PDEATHSIG, SIGKILL);
  if (getppid() != keeper) _exit(1);
  int score = open("/proc/self/oom_score_adj", O_WRONLY | O_CLOEXEC);
  if (score >= 0) {
    ssize_t written = write(score, "900", 3);
    (void)written;
    close(score);
  }
  errno = 0;
  if (nice(10) < 0 && errno) perror("yore-keep: nice");
  prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
  int nothing = open("/dev/null", O_RDONLY | O_CLOEXEC);
  if (nothing < 0 || dup2(nothing, STDIN_FILENO) < 0) _exit(1);
  sigprocmask(SIG_UNBLOCK, signals, NULL);
  execv(argv[0], argv);
  fprintf(stderr, "yore-keep: %s: %s\n", argv[0], strerror(errno));
  _exit(127);
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fputs("usage: yore-keep <program> [argument …]\n", stderr);
    return 64;
  }
  sigset_t signals;
  sigemptyset(&signals);
  sigaddset(&signals, SIGCHLD);
  sigaddset(&signals, SIGTERM);
  sigaddset(&signals, SIGINT);
  sigaddset(&signals, SIGHUP);
  sigprocmask(SIG_BLOCK, &signals, NULL);
  int told = signalfd(-1, &signals, SFD_CLOEXEC);
  if (told < 0) {
    perror("yore-keep: signalfd");
    return 1;
  }
  pid_t keeper = getpid(), child = fork();
  if (child < 0) {
    perror("yore-keep: fork");
    return 1;
  }
  if (child == 0) become(argv + 1, keeper, &signals);

  struct pollfd watched[] = {{.fd = told, .events = POLLIN}, {.fd = STDIN_FILENO, .events = POLLIN}};
  bool ending = false;
  for (;;) {
    int ready = poll(watched, ending ? 1 : 2, ending ? GRACE_MS : -1);
    if (ready < 0 && errno != EINTR) break;
    if (ready == 0) kill(child, SIGKILL);
    bool end = false;
    if (ready > 0 && watched[0].revents) {
      struct signalfd_siginfo info;
      if (read(told, &info, sizeof info) == sizeof info && info.ssi_signo != SIGCHLD) end = true;
      int status;
      if (waitpid(child, &status, WNOHANG) == child)
        return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
    }
    if (ready > 0 && !ending && watched[1].revents) {
      char ignored[256];
      ssize_t size = read(STDIN_FILENO, ignored, sizeof ignored);
      if (size == 0 || (size < 0 && errno != EINTR && errno != EAGAIN)) end = true;
    }
    if (end && !ending) {
      ending = true;
      kill(child, SIGTERM);
    }
  }
  kill(child, SIGKILL);
  return 1;
}
