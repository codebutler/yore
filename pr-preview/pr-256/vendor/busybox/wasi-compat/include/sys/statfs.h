#ifndef _COMPAT_SYS_STATFS_H
#define _COMPAT_SYS_STATFS_H
#include <sys/types.h>
typedef struct { int __val[2]; } __statfs_fsid_t;
struct statfs {
  unsigned long f_type, f_bsize;
  unsigned long f_blocks, f_bfree, f_bavail;
  unsigned long f_files, f_ffree;
  __statfs_fsid_t f_fsid;
  unsigned long f_namelen, f_frsize, f_flags, f_spare[4];
};
int statfs(const char *, struct statfs *);
int fstatfs(int, struct statfs *);
#endif
