#ifndef _COMPAT_PWD_H
#define _COMPAT_PWD_H
#include <stddef.h>
#include <__typedef_uid_t.h>
#include <__typedef_gid_t.h>
struct passwd {
  char *pw_name; char *pw_passwd; uid_t pw_uid; gid_t pw_gid;
  char *pw_gecos; char *pw_dir; char *pw_shell;
};
struct passwd *getpwnam(const char *);
struct passwd *getpwuid(uid_t);
struct passwd *getpwent(void);
void setpwent(void);
void endpwent(void);
int getpwnam_r(const char *, struct passwd *, char *, size_t, struct passwd **);
int getpwuid_r(uid_t, struct passwd *, char *, size_t, struct passwd **);
#endif
