// `yore-apart <program> [argument …]`: becomes a program that reaches no abstract
// socket of a program outside. A sandbox with the computer's network needs it:
// abstract sockets belong to the network, not to a folder that could be left out,
// and services of the session answer on them. What the program starts is as much
// apart, and they reach each other's.
//
// The kernel can since Linux 6.12 (Landlock's sixth version). On an older one the
// program runs all the same, and reaches them.
#include "../../../sdk/platform/native/linux/shut-in.h"

#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>

int main(int argc, char **argv) {
  if (argc < 2) {
    fputs("usage: yore-apart <program> [argument …]\n", stderr);
    return 64;
  }
  int abi = shut_in_abi();
  if (abi >= SHUT_IN_SCOPES && (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || !shut_in_from_sockets()))
    fprintf(stderr, "yore-apart: %s: it reaches the abstract sockets\n", strerror(errno));
  execvp(argv[1], argv + 1);
  fprintf(stderr, "yore-apart: %s: %s\n", argv[1], strerror(errno));
  return 127;
}
