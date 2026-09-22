#ifndef _COMPAT_SGTTY_H
#define _COMPAT_SGTTY_H
struct sgttyb { char sg_ispeed, sg_ospeed, sg_erase, sg_kill; int sg_flags; };
#define TIOCGETP 0x5409
#define TIOCSETN 0x540A
#endif
