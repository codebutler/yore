#ifndef _COMPAT_SYS_WAIT_H
#define _COMPAT_SYS_WAIT_H
#include <sys/types.h>
#define WNOHANG 1
#define WUNTRACED 2
#define WCONTINUED 8
#define WIFEXITED(s)   (((s)&0x7f)==0)
#define WEXITSTATUS(s) (((s)&0xff00)>>8)
#define WIFSIGNALED(s) (((signed char)(((s)&0x7f)+1)>>1)>0)
#define WTERMSIG(s)    ((s)&0x7f)
#define WIFSTOPPED(s)  (((s)&0xff)==0x7f)
#define WSTOPSIG(s)    WEXITSTATUS(s)
#define WIFCONTINUED(s) ((s)==0xffff)
#define WCOREDUMP(s)   ((s)&0x80)
pid_t wait(int *);
pid_t waitpid(pid_t, int *, int);
#endif
