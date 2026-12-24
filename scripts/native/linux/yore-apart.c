// `yore-apart <program> [argument …]`: becomes a program that reaches no abstract
// socket of a program outside. A sandbox with the computer's network needs it:
// abstract sockets belong to the network, not to a folder that could be left out,
// and services of the session answer on them. What the program starts is as much
// apart, and they reach each other's.
//
// The kernel can since Linux 6.12 (Landlock's sixth version). Where it cannot, the
// program is not started. `yore-apart --check` tries it on a socket of its own, and
// ends well only if that was out of reach: who would start a program asks first,
// and gives it no network otherwise.
#include "../../../sdk/platform/native/linux/shut-in.h"

#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>

/// This process, from here on. False, with `errno`, where it could not be done.
static bool keep_apart(void) {
  if (shut_in_abi() < SHUT_IN_SCOPES) {
    errno = ENOSYS;
    return false;
  }
  return prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == 0 && shut_in_from_sockets();
}

/// Whether a process that is kept apart does not reach a socket of this one.
static bool check(void) {
  struct sockaddr_un name = {.sun_family = AF_UNIX};
  socklen_t length = sizeof name.sun_family;
  int server = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  // Bound with no name it gets an abstract one, which nobody else has.
  if (server < 0 || bind(server, (struct sockaddr *)&name, length) || listen(server, 1)) return false;
  length = sizeof name;
  if (getsockname(server, (struct sockaddr *)&name, &length)) return false;
  pid_t child = fork();
  if (child == 0) {
    if (!keep_apart()) _exit(1);
    int client = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    _exit(client >= 0 && connect(client, (struct sockaddr *)&name, length) && errno == EPERM ? 0 : 1);
  }
  int end = 1;
  return child > 0 && waitpid(child, &end, 0) == child && end == 0;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fputs("usage: yore-apart <program> [argument …]\n       yore-apart --check\n", stderr);
    return 64;
  }
  if (!strcmp(argv[1], "--check")) return check() ? 0 : 1;
  if (!keep_apart()) {
    fprintf(stderr, "yore-apart: %s cannot be kept from abstract sockets: %s\n", argv[1], strerror(errno));
    return 126;
  }
  execvp(argv[1], argv + 1);
  fprintf(stderr, "yore-apart: %s: %s\n", argv[1], strerror(errno));
  return 127;
}
