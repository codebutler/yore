#ifndef _COMPAT_SYS_MOUNT_H
#define _COMPAT_SYS_MOUNT_H
#include <sys/ioctl.h>
#define BLKGETSIZE _IO(0x12,96)
#define MS_RDONLY 1
#define MS_REMOUNT 32
#define MS_BIND 4096
#define MS_MOVE 8192
#define MNT_DETACH 2
#define MNT_FORCE 1
int mount(const char *, const char *, const char *, unsigned long, const void *);
int umount(const char *);
int umount2(const char *, int);
#endif
