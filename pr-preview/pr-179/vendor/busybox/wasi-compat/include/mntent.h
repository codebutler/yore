#ifndef _COMPAT_MNTENT_H
#define _COMPAT_MNTENT_H
#include <stdio.h>
struct mntent {
  char *mnt_fsname; char *mnt_dir; char *mnt_type; char *mnt_opts;
  int mnt_freq; int mnt_passno;
};
#define MNTOPT_DEFAULTS "defaults"
FILE *setmntent(const char *, const char *);
struct mntent *getmntent(FILE *);
struct mntent *getmntent_r(FILE *, struct mntent *, char *, int);
int addmntent(FILE *, const struct mntent *);
int endmntent(FILE *);
char *hasmntopt(const struct mntent *, const char *);
#endif
