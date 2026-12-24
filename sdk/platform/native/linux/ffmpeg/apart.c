// `yore-media film|sound|pictures`: decodes one film, one sound, or one picture
// after another, for a program that must not fall over what is in them (the
// desktop, and whatever makes the pictures of icons). The kernel lets this process
// read and write what it was given, and nothing else: it opens no file, starts no
// program, and has no network. ../apart.ts and ../pictures-apart.ts talk to it.
//
//   0   what is asked: four doubles, the first of which says what
//   1   what is answered: eight doubles, of which the first says what and the
//       last how many bytes follow
//   3   the file (a picture's bytes follow the question instead)
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>

#include "calls.h"

#define FILE_GIVEN 3
#define MOST_FRAMES 8192
#define MOST_CHANNELS 8
// What it may fill with a film. Pictures of 8K, sixteen of them, fit.
#define MOST_MEMORY ((rlim_t)2 << 30)

// Of a picture's file.
#define MOST_PICTURE_BYTES (16 << 20)

enum asked { SHOWN = 1, SEEK = 2, FIT = 3, READ = 4, DRAW = 5 };
enum told { OPEN = 1, PICTURE = 2, OVER = 3, FAILED = 4, SOUND = 5, DONE = 6 };

struct question {
  double what, a, b, c;
};
struct answer {
  double what, values[6], bytes;
};

/// The end that is given to a child may be one that does not wait.
static void wait_for(int file, short what) {
  struct pollfd one = {.fd = file, .events = what};
  poll(&one, 1, -1);
}

static void take(void *into, size_t length) {
  size_t done = 0;
  while (done < length) {
    ssize_t count = read(0, (char *)into + done, length - done);
    if (count > 0) done += (size_t)count;
    else if (count < 0 && errno == EAGAIN) wait_for(0, POLLIN);
    else if (count < 0 && errno == EINTR) continue;
    else _exit(0); // Nobody asks any more.
  }
}

static void hear(struct question *question) { take(question, sizeof *question); }

static void put(const void *bytes, size_t length) {
  size_t done = 0;
  while (done < length) {
    ssize_t count = write(1, (const char *)bytes + done, length - done);
    if (count > 0) done += (size_t)count;
    else if (count < 0 && errno == EAGAIN) wait_for(1, POLLOUT);
    else if (count < 0 && errno == EINTR) continue;
    else _exit(0); // Nobody listens any more.
  }
}

static void tell(enum told what, const double *values, int count, const void *bytes, size_t length) {
  struct answer answer = {.what = what, .bytes = (double)length};
  for (int index = 0; index < count; index++) answer.values[index] = values[index];
  put(&answer, sizeof answer);
  put(bytes, length);
}

static void tell_failure(const char *why) { tell(FAILED, NULL, 0, why, strlen(why)); }

static void give_up(const char *why) {
  tell_failure(why);
  _exit(1);
}

/// What decoding takes of the kernel once the libraries are loaded. (What
/// `newfstatat` tells of a file is not what is in it; the C library asks it
/// about files that are open.) Threads and prctl have rules of their own.
static const int ALLOWED[] = {
    SYS_read, SYS_write, SYS_readv, SYS_writev, SYS_pread64, SYS_lseek, SYS_close, SYS_ppoll,
    SYS_fstat, SYS_newfstatat, SYS_mmap, SYS_munmap, SYS_mprotect, SYS_mremap, SYS_madvise,
    SYS_brk, SYS_futex, SYS_set_robust_list, SYS_rseq, SYS_exit, SYS_exit_group,
    SYS_rt_sigaction, SYS_rt_sigprocmask, SYS_rt_sigreturn, SYS_sigaltstack, SYS_restart_syscall,
    SYS_sched_getaffinity, SYS_sched_yield, SYS_getpid, SYS_gettid, SYS_clock_gettime,
    SYS_clock_nanosleep, SYS_nanosleep, SYS_gettimeofday, SYS_getrandom, SYS_sysinfo,
#ifdef SYS_poll
    SYS_poll,
#endif
};
#define ALLOWED_COUNT (sizeof ALLOWED / sizeof *ALLOWED)

#if defined(__x86_64__)
#define THIS_KIND AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define THIS_KIND AUDIT_ARCH_AARCH64
#else
#error "yore-media: which system calls does this processor have?"
#endif

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define IF_IS(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (value), (yes), (no))
#define IF_HAS(bits, yes, no) BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, (bits), (yes), (no))
#define ANSWER(what) BPF_STMT(BPF_RET | BPF_K, (what))

/// Whoever started this may be killed while a long step is under way, in which
/// nobody notices that the questions are over.
static void end_with_who_asks(void) {
  if (prctl(PR_SET_PDEATHSIG, SIGKILL, 0, 0, 0) < 0) give_up("The decoder would be left behind");
  // It may have been before that.
  struct pollfd asker = {.fd = 0};
  if (poll(&asker, 1, 0) > 0) _exit(0);
}

static int shut_in(void) {
  // Where memory runs out this ends, and not a program of the user's.
  FILE *score = fopen("/proc/self/oom_score_adj", "we");
  if (score) {
    fputs("800", score);
    fclose(score);
  }
  struct rlimit most = {MOST_MEMORY, MOST_MEMORY}, none = {0, 0};
  if (setrlimit(RLIMIT_DATA, &most) < 0 || setrlimit(RLIMIT_CORE, &none) < 0) return -1;
  if (syscall(SYS_close_range, FILE_GIVEN + 1, ~0u, 0) < 0) return -1;
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0) return -1;

  const struct sock_filter first[] = {
      LOAD(arch),
      IF_IS(THIS_KIND, 1, 0),
      ANSWER(SECCOMP_RET_KILL_PROCESS),
      LOAD(nr),
      // What clone3 is asked for cannot be seen from here. The C library goes
      // on with clone, by which only threads are made.
      IF_IS(SYS_clone3, 0, 1),
      ANSWER(SECCOMP_RET_ERRNO | ENOSYS),
      IF_IS(SYS_clone, 0, 4),
      LOAD(args[0]),
      IF_HAS(CLONE_THREAD, 0, 1),
      ANSWER(SECCOMP_RET_ALLOW),
      ANSWER(SECCOMP_RET_ERRNO | EPERM),
      // Threads have names. What else it does would take back that this ends
      // with who started it.
      IF_IS(SYS_prctl, 0, 4),
      LOAD(args[0]),
      IF_IS(PR_SET_NAME, 0, 1),
      ANSWER(SECCOMP_RET_ALLOW),
      ANSWER(SECCOMP_RET_ERRNO | EPERM),
  };
  enum { FIRST = sizeof first / sizeof *first };
  struct sock_filter rules[FIRST + ALLOWED_COUNT + 2];
  memcpy(rules, first, sizeof first);
  struct sock_filter *next = rules + FIRST;
  for (size_t index = 0; index < ALLOWED_COUNT; index++) {
    // To the last of them, past the refusal.
    const struct sock_filter one =
        IF_IS((unsigned)ALLOWED[index], (unsigned char)(ALLOWED_COUNT - index), 0);
    *next++ = one;
  }
  const struct sock_filter last[] = {ANSWER(SECCOMP_RET_ERRNO | EPERM), ANSWER(SECCOMP_RET_ALLOW)};
  memcpy(next, last, sizeof last);
  const struct sock_fprog program = {.len = FIRST + ALLOWED_COUNT + 2, .filter = rules};
  return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program);
}

// ── A film ─────────────────────────────────────────────────────────────────

struct showing {
  struct yore_film *film;
  pthread_mutex_t lock;
  pthread_cond_t changed;
  int room; // How many pictures more are wanted ahead.
  int jumps;
};

/// Sends its pictures ahead of their time, as many as there is room for.
static void *show(void *of) {
  struct showing *showing = of;
  int opened = 0, over = -1;
  for (;;) {
    pthread_mutex_lock(&showing->lock);
    while (showing->room < 1 || over == showing->jumps)
      pthread_cond_wait(&showing->changed, &showing->lock);
    pthread_mutex_unlock(&showing->lock);
    const uint8_t *pixels = NULL;
    double about[6];
    int there = yore_film_next(showing->film, 1000, &pixels, about);
    if (there < 0) give_up(yore_film_error(showing->film));
    if (there == 0) continue;
    if (!opened) {
      double format[4];
      yore_film_format(showing->film, format);
      tell(OPEN, format, 4, NULL, 0);
      opened = 1;
    }
    if (there == 2) {
      over = (int)about[5];
      tell(OVER, about + 5, 1, NULL, 0);
      continue;
    }
    pthread_mutex_lock(&showing->lock);
    showing->room--;
    pthread_mutex_unlock(&showing->lock);
    tell(PICTURE, about, 6, pixels, (size_t)about[1] * (size_t)about[2]);
  }
  return NULL;
}

static void film(void) {
  static struct showing showing = {.lock = PTHREAD_MUTEX_INITIALIZER,
                                   .changed = PTHREAD_COND_INITIALIZER};
  showing.film = yore_film_open(FILE_GIVEN);
  pthread_t thread;
  if (!showing.film || pthread_create(&thread, NULL, show, &showing) != 0)
    give_up("The film cannot be opened: out of memory");
  for (;;) {
    struct question question;
    hear(&question);
    pthread_mutex_lock(&showing.lock);
    switch ((enum asked)question.what) {
      case SHOWN:
        showing.room += (int)question.a;
        yore_film_clock(showing.film, question.b);
        break;
      case SEEK:
        showing.jumps++;
        yore_film_seek(showing.film, question.a);
        break;
      case FIT:
        yore_film_fit(showing.film, (int)question.a, (int)question.b, question.c != 0);
        break;
      case READ:
      case DRAW: break;
    }
    pthread_cond_broadcast(&showing.changed);
    pthread_mutex_unlock(&showing.lock);
  }
}

// ── A sound ────────────────────────────────────────────────────────────────

static void sound(void) {
  struct yore_media *media = yore_media_open(FILE_GIVEN);
  if (!media) give_up(yore_media_error());
  double format[3];
  yore_media_format(media, format);
  tell(OPEN, format, 3, NULL, 0);
  static float samples[MOST_FRAMES * MOST_CHANNELS];
  for (;;) {
    struct question question;
    hear(&question);
    if (question.what == READ) {
      int frames = (int)question.a;
      if (frames < 1 || frames > MOST_FRAMES) frames = MOST_FRAMES;
      double count = yore_media_read(media, samples, frames);
      if (count < 0) tell_failure(yore_media_error());
      else tell(SOUND, &count, 1, samples, (size_t)(count * format[1]) * sizeof *samples);
    } else if (question.what == SEEK) {
      if (yore_media_seek(media, question.a) < 0) tell_failure(yore_media_error());
      else tell(DONE, NULL, 0, NULL, 0);
    }
  }
}

// ── Pictures ───────────────────────────────────────────────────────────────

/// One after another, until nobody asks any more. One that cannot be read is no
/// reason to end.
static void pictures(void) {
  for (;;) {
    struct question question;
    hear(&question);
    if (question.what != DRAW || !(question.a >= 1 && question.a <= MOST_PICTURE_BYTES))
      give_up("No such picture is read");
    size_t bytes = (size_t)question.a;
    uint8_t *data = malloc(bytes);
    if (!data) give_up("The picture cannot be read: out of memory");
    take(data, bytes);
    int width = 0, height = 0, size = question.b >= 1 && question.b <= 4096 ? (int)question.b : 1;
    uint8_t *pixels = yore_picture(data, bytes, size, &width, &height);
    free(data);
    if (pixels) {
      const double about[2] = {width, height};
      tell(PICTURE, about, 2, pixels, (size_t)width * (size_t)height * 4);
    } else {
      tell_failure(yore_picture_error());
    }
    free(pixels);
  }
}

int main(int count, char **words) {
  void (*work)(void) = NULL;
  if (count == 2 && !strcmp(words[1], "film")) work = film;
  if (count == 2 && !strcmp(words[1], "sound")) work = sound;
  if (count == 2 && !strcmp(words[1], "pictures")) work = pictures;
  if (!work) {
    fputs("usage: yore-media film|sound 3< file, or yore-media pictures\n", stderr);
    return 2;
  }
  signal(SIGPIPE, SIG_IGN);
  end_with_who_asks();
  if (shut_in() < 0) give_up("The decoder could not be shut in");
  work();
}
