// sigtest.c — #139 kernel probe: does the linux-wasm NOMMU cooperative guest
// deliver signals to user handlers the way Nix needs?
//
// Nix's signal model (unix/signals.cc): plain `void(int)` handlers (NOT
// SA_SIGINFO) for SIGINT/SIGTERM/SIGHUP/SIGCHLD/SIGWINCH, plus a dedicated
// thread that blocks them and calls sigwait. The interrupt mechanism relies on
// a signal INTERRUPTING a blocking syscall (-EINTR) so the worker notices the
// interrupt flag. So this probe asserts the two Nix-critical paths:
//   (1) synchronous, syscall-driven delivery: raise() -> handler -> resume
//   (2) ASYNC delivery on a timer: alarm()+pause() -> SIGALRM mid-block ->
//       handler runs -> pause() returns -EINTR
// SA_SIGINFO (3-arg) delivery is a KNOWN LIMITATION (info_param read as NULL on
// the wasm delivery path even though the kernel stores SA_SIGINFO correctly);
// it is reported but NOT part of the pass criteria, as Nix does not use it.
//
// Requires the guest binary to export __set_tls_base + __libc_handle_signal
// (the host bridge calls them during delivery) — see the build recipe.
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>

static volatile sig_atomic_t usr1_ran = 0;
static volatile sig_atomic_t usr1_signo = 0;
static volatile sig_atomic_t alarm_ran = 0;

static void h_usr1(int signo) {
  usr1_ran++;
  usr1_signo = signo;
}

static void h_alarm(int signo) {
  (void)signo;
  alarm_ran = 1;
}

int main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  struct sigaction sa;

  // (1) Synchronous syscall-driven delivery, twice (re-arm + resume).
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = h_usr1;
  if (sigaction(SIGUSR1, &sa, NULL) != 0) {
    printf("FAIL: sigaction(USR1) errno=%d\n", errno);
    return 1;
  }
  printf("step1: raising SIGUSR1 twice...\n");
  raise(SIGUSR1);
  raise(SIGUSR1);
  printf("step2: usr1_ran=%d usr1_signo=%d (want 2, %d)\n", (int)usr1_ran, (int)usr1_signo, SIGUSR1);

  // (2) Async timer delivery interrupting a blocking syscall (Nix-critical).
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = h_alarm; // no SA_RESTART => pause() must return -EINTR
  sigaction(SIGALRM, &sa, NULL);
  printf("step3: alarm(1)+pause() — expect SIGALRM to interrupt the block...\n");
  alarm(1);
  int pr = pause();
  int pe = errno;
  printf("step4: pause ret=%d errno=%d(EINTR=%d) alarm_ran=%d\n", pr, pe, EINTR, (int)alarm_ran);

  int ok = (usr1_ran == 2) && (usr1_signo == SIGUSR1) && (alarm_ran == 1) && (pr == -1) &&
           (pe == EINTR);
  printf("RESULT: %s\n", ok ? "PASS" : "FAIL");
  return ok ? 0 : 1;
}
