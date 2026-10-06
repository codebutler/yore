/* Optional floppy geometry ABI; unsupported requests fail ENOTTY. */
#ifndef _COMPAT_LINUX_FD_H
#define _COMPAT_LINUX_FD_H
#include <sys/ioctl.h>
struct floppy_struct {
    unsigned int size, sect, head, track, stretch;
    unsigned char gap, rate, spec1, fmt_gap;
    const char *name;
};
#define FDGETPRM _IOR(2, 0x04, struct floppy_struct)
#endif
