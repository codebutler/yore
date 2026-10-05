#ifndef _WASI_EXTRA_H
#ifndef __ASSEMBLER__
#define _WASI_EXTRA_H
#include <stdio.h>
#include <sys/types.h>
#include <signal.h>
#include <fcntl.h>
#ifndef O_NDELAY
#define O_NDELAY O_NONBLOCK
#endif
#ifndef POLLPRI
#define POLLPRI 2
#endif
#ifndef F_DUPFD
#define F_DUPFD 0
#endif
/* POSIX funcs/types wasi-libc omits — declared here, stubbed in wasi_stubs.c */
void tzset(void);
FILE *popen(const char *, const char *);
int   pclose(FILE *);
int   chown(const char *, uid_t, gid_t);
int   fchown(int, uid_t, gid_t);
int   fchdir(int);
void  sync(void);
int   execlp(const char *, const char *, ...);
int   lchown(const char *, uid_t, gid_t);
int   mknod(const char *, mode_t, dev_t);
int   mkfifo(const char *, mode_t);
unsigned alarm(unsigned);
int   kill(pid_t, int);
/* emulated <signal.h> lacks sigaction + sigset ops — complete them */
#ifndef SA_RESTART
#define SA_RESTART  0x10000000
#endif
#ifndef SA_SIGINFO
#define SA_SIGINFO  4
#endif
#ifndef SIG_BLOCK
#define SIG_BLOCK   0
#define SIG_UNBLOCK 1
#define SIG_SETMASK 2
#endif
struct sigaction {
  union { void (*sa_handler)(int); void (*sa_sigaction)(int, void *, void *); } __u;
  sigset_t sa_mask;
  int sa_flags;
  void (*sa_restorer)(void);
};
#define sa_handler   __u.sa_handler
#define sa_sigaction __u.sa_sigaction
int sigaction(int, const struct sigaction *, struct sigaction *);
int sigprocmask(int, const sigset_t *, sigset_t *);
int sigemptyset(sigset_t *);
int sigfillset(sigset_t *);
int sigaddset(sigset_t *, int);
int sigdelset(sigset_t *, int);
int sigismember(const sigset_t *, int);
int sigsuspend(const sigset_t *);
int sigpending(sigset_t *);
int sigisemptyset(const sigset_t *);
#endif /* __ASSEMBLER__ */
#endif
